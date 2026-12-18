/**
 * Backups delete things, so these pin what decides what goes: only this database's own
 * backups, only from before the last three India days and past the newest nine, and only once
 * the new one has uploaded. Plus the parts a
 * restore depends on — a tar header `tar` accepts, and the database read from DATABASE_URL.
 */
import { gunzipSync } from "zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const s3 = vi.hoisted(() => ({
  objects: [] as { Key: string; LastModified: Date }[],
  calls: [] as string[],
  failPut: false,
}));

vi.mock("@aws-sdk/client-s3", () => {
  class Command {
    constructor(public input: Record<string, unknown>) {}
  }
  class PutObjectCommand extends Command {}
  class ListObjectsV2Command extends Command {}
  class DeleteObjectCommand extends Command {}
  class S3Client {
    async send(command: Command) {
      const key = command.input.Key as string;
      if (command instanceof PutObjectCommand) {
        s3.calls.push(`put ${key}`);
        if (s3.failPut) throw new Error("upload refused");
        s3.objects.push({ Key: key, LastModified: new Date() });
        return {};
      }
      if (command instanceof DeleteObjectCommand) {
        s3.calls.push(`delete ${key}`);
        s3.objects = s3.objects.filter(object => object.Key !== key);
        return {};
      }
      s3.calls.push("list");
      return { Contents: [...s3.objects], IsTruncated: false };
    }
  }
  return { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectCommand };
});

vi.mock("mongodb", async importOriginal => {
  const real = await importOriginal<typeof import("mongodb")>();
  const docs = [{ _id: 1, name: "Asha" }].map(doc => Buffer.from(real.BSON.serialize(doc)));
  class MongoClient {
    async connect() {}
    async close() {}
    db() {
      return {
        listCollections: () => ({
          toArray: async () => [{ name: "registration", options: {} }, { name: "system.views" }],
        }),
        collection: () => ({
          find: () => docs,
          listIndexes: () => ({ toArray: async () => [{ v: 2, key: { _id: 1 }, name: "_id_" }] }),
        }),
      };
    }
  }
  return { ...real, MongoClient };
});

import {
  backupConfig,
  backupConfigs,
  backupDayIst,
  backupIfDue,
  backupKey,
  backupsToDelete,
  buildArchive,
  databaseTarget,
  isBackupDue,
  latestBackupTime,
  ourBackups,
  runBackup,
  tarHeader,
} from "./backup";

const ENV = {
  R2_ACCOUNT_ID: "acct",
  R2_ACCESS_KEY_ID: "id",
  R2_SECRET_ACCESS_KEY: "secret",
  R2_BUCKET: "upasana",
  DATABASE_URL: "mongodb+srv://u:p@upasana.ab12cd.mongodb.net/upasanadb?retryWrites=true",
};

beforeEach(() => {
  s3.objects = [];
  s3.calls = [];
  s3.failPut = false;
  for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
});
afterEach(() => vi.unstubAllEnvs());

const at = (iso: string) => new Date(iso);

describe("backupKey", () => {
  it("is UTC, without colons or milliseconds, and sorts as text in time order", () => {
    const key = backupKey("db-backups/", "upasanadb", at("2027-01-30T06:05:09.123Z"));
    expect(key).toBe("db-backups/upasanadb-2027-01-30T06-05-09Z.tar.gz");
    expect(
      backupKey("", "x", at("2027-01-30T18:00:00Z")) >
        backupKey("", "x", at("2027-01-30T06:00:00Z"))
    ).toBe(true);
  });
});

describe("ourBackups / backupsToDelete", () => {
  const key = (iso: string, db = "upasanadb") => ({ Key: backupKey("db-backups/", db, at(iso)) });

  /** Three a day at 6 am, 2 pm and 10 pm India time, for each `DD` of December 2026. */
  const days = (...dd: string[]) =>
    dd.flatMap(d => ["06", "14", "22"].map(h => key(`2026-12-${d}T${h}:00:00+05:30`)));
  const toDelete = (listed: { Key: string }[]) =>
    backupsToDelete(ourBackups(listed, "db-backups/", "upasanadb"));

  it("on 16 Dec keeps every copy from the 14th, 15th and 16th, and deletes the 13th's", () => {
    const listed = days("13", "14", "15", "16");
    expect(toDelete(listed)).toEqual([
      "db-backups/upasanadb-2026-12-13T16-30-00Z.tar.gz",
      "db-backups/upasanadb-2026-12-13T08-30-00Z.tar.gz",
      "db-backups/upasanadb-2026-12-13T00-30-00Z.tar.gz",
    ]);
  });

  it("on the 16th's first copies, lets go of the 13th only as far as nine are still kept", () => {
    // 10 pm on the 15th: the 13th is still one of the three days.
    expect(toDelete(days("13", "14", "15"))).toEqual([]);
    // 6 am on the 16th: the 13th's 6 am goes; its 2 pm and 10 pm make up the nine.
    const at6 = [...days("13", "14", "15"), key("2026-12-16T06:00:00+05:30")];
    expect(toDelete(at6)).toEqual(["db-backups/upasanadb-2026-12-13T00-30-00Z.tar.gz"]);
    // 2 pm on the 16th: its 2 pm goes too.
    const at2 = [...at6, key("2026-12-16T14:00:00+05:30")];
    expect(toDelete(at2)).toEqual([
      "db-backups/upasanadb-2026-12-13T08-30-00Z.tar.gz",
      "db-backups/upasanadb-2026-12-13T00-30-00Z.tar.gz",
    ]);
  });

  it("counts India days, not UTC ones", () => {
    // 2 am India time on the 14th is still the 13th in UTC.
    expect(backupDayIst(key("2026-12-14T02:00:00+05:30").Key)).toBe("2026-12-14");
    expect(backupDayIst(key("2026-12-13T23:59:00+05:30").Key)).toBe("2026-12-13");
    const listed = [
      ...days("14", "15", "16"),
      key("2026-12-14T02:00:00+05:30"),
      key("2026-12-13T23:59:00+05:30"),
      key("2026-12-13T22:00:00+05:30"),
    ];
    expect(toDelete(listed)).toEqual([
      "db-backups/upasanadb-2026-12-13T18-29-00Z.tar.gz",
      "db-backups/upasanadb-2026-12-13T16-30-00Z.tar.gz",
    ]);
  });

  it("keeps an extra manual copy on a kept day rather than pushing an older day out", () => {
    const listed = [...days("13", "14", "15", "16"), key("2026-12-14T11:15:00+05:30")];
    expect(toDelete(listed)).toHaveLength(3);
    expect(toDelete(listed).every(k => k.includes("2026-12-13T"))).toBe(true);
  });

  it("never leaves fewer than nine, after the app was stopped for days", () => {
    // Nothing from 14 to 18 Dec, then one copy on the 19th.
    const listed = [...days("11", "12", "13"), key("2026-12-19T09:00:00+05:30")];
    expect(toDelete(listed)).toEqual(["db-backups/upasanadb-2026-12-11T00-30-00Z.tar.gz"]);
  });

  it("never counts or deletes a file it did not write, or another database's backup", () => {
    const listed = [
      key("2027-01-28T06:00:00Z", "otherdb"),
      key("2027-01-28T06:00:00Z", "upasanadb-old"),
      { Key: "db-backups/upasanadb-manual-copy.tar.gz" },
      { Key: "db-backups/notes.txt" },
      key("2027-01-30T06:00:00Z"),
    ];
    const ours = ourBackups(listed, "db-backups/", "upasanadb");
    expect(ours.map(object => object.Key)).toEqual([
      "db-backups/upasanadb-2027-01-30T06-00-00Z.tar.gz",
    ]);
    expect(backupsToDelete(ours)).toEqual([]);
  });
});

describe("latestBackupTime", () => {
  const latest = (iso: string) => latestBackupTime(at(iso)).toISOString();
  it("is 6 am, 2 pm or 10 pm in India, from the minute it strikes", () => {
    expect(latest("2027-01-30T06:00:00+05:30")).toBe("2027-01-30T00:30:00.000Z");
    expect(latest("2027-01-30T13:59:59+05:30")).toBe("2027-01-30T00:30:00.000Z");
    expect(latest("2027-01-30T14:00:00+05:30")).toBe("2027-01-30T08:30:00.000Z");
    expect(latest("2027-01-30T22:00:00+05:30")).toBe("2027-01-30T16:30:00.000Z");
  });
  it("is last night's 10 pm until 6 am, across both the Indian and the UTC midnight", () => {
    for (const time of ["00:00:00", "03:00:00", "05:29:59", "05:30:00", "05:59:59"])
      expect(latest(`2027-01-30T${time}+05:30`)).toBe("2027-01-29T16:30:00.000Z");
  });
});

describe("isBackupDue", () => {
  const now = at("2027-01-30T14:05:00+05:30");
  it("is due with no backup at all", () => expect(isBackupDue(undefined, now)).toBe(true));
  it("is due when the newest backup is from before the latest backup time", () => {
    expect(isBackupDue({ LastModified: at("2027-01-30T13:59:59+05:30") }, now)).toBe(true);
    expect(isBackupDue({ LastModified: at("2027-01-30T14:00:00+05:30") }, now)).toBe(false);
  });

  /** Takes a backup whenever a check finds one due; returns when, as `DD HH:mm` India time. */
  const simulate = (from: string, to: string, appRunning: (hourIst: number) => boolean) => {
    const taken: string[] = [];
    let newest: { LastModified: Date } | undefined = { LastModified: at(from) };
    for (let t = at(from).getTime(); t < at(to).getTime(); t += 15 * 60 * 1000) {
      const ist = new Date(t + 330 * 60 * 1000);
      if (!appRunning(ist.getUTCHours()) || !isBackupDue(newest, new Date(t))) continue;
      // It finishes a few seconds after the check that started it, which is what made an
      // "8 hours since the last one" rule slip by a check every time.
      newest = { LastModified: new Date(t + 5000) };
      taken.push(ist.toISOString().slice(8, 16).replace("T", " "));
    }
    return taken;
  };

  it("takes exactly three a day, without drifting", () => {
    const taken = simulate("2027-01-01T00:07:00+05:30", "2027-01-31T00:07:00+05:30", () => true);
    expect(taken).toHaveLength(90);
    expect(taken.slice(-3)).toEqual(["30 06:07", "30 14:07", "30 22:07"]);
  });

  it("makes up a time missed while the app was stopped, and the next is still on time", () => {
    const awake = (hour: number) => hour >= 9;
    expect(simulate("2027-01-01T00:00:00+05:30", "2027-01-03T00:00:00+05:30", awake)).toEqual([
      "01 09:00",
      "01 14:00",
      "01 22:00",
      "02 09:00",
      "02 14:00",
      "02 22:00",
    ]);
  });
});

describe("databaseTarget", () => {
  it("reads the database from an Atlas srv address", () => {
    expect(databaseTarget(ENV.DATABASE_URL)).toMatchObject({
      dbName: "upasanadb",
      host: "upasana.ab12cd.mongodb.net",
    });
  });
  it("accepts a replica set's list of hosts", () => {
    const url = "mongodb://u:p@h1:27017,h2:27017,h3:27017/upasanadb?replicaSet=rs0";
    expect(databaseTarget(url)).toMatchObject({
      dbName: "upasanadb",
      host: "h1:27017,h2:27017,h3:27017",
    });
  });
  it("refuses an address with no database, rather than backing up `test`", () => {
    expect(() => databaseTarget("mongodb://localhost:27017/?replicaSet=rs0")).toThrow(
      /no database/
    );
  });
});

describe("the archive", () => {
  it("writes a ustar header whose checksum tar will accept", () => {
    const header = tarHeader("upasanadb/registration.bson", 1234, at("2027-01-30T06:00:00Z"));
    expect(header.length).toBe(512);
    expect(header.toString("ascii", 257, 262)).toBe("ustar");
    expect(parseInt(header.toString("ascii", 124, 135), 8)).toBe(1234);
    const stored = parseInt(header.toString("ascii", 148, 154), 8);
    const blanked = Buffer.from(header);
    blanked.fill(" ", 148, 156);
    expect(stored).toBe(blanked.reduce((sum, byte) => sum + byte, 0));
  });

  it("is a mongodump folder: .bson and .metadata.json per collection, system.* left out", async () => {
    const { body, collections, documents } = await buildArchive(ENV.DATABASE_URL, "upasanadb");
    const tar = gunzipSync(body);
    const names: string[] = [];
    for (let offset = 0; offset < tar.length && tar[offset] !== 0;) {
      const name = tar.toString("utf8", offset, offset + 100).replace(/\0.*$/s, "");
      const size = parseInt(tar.toString("ascii", offset + 124, offset + 135), 8);
      names.push(name);
      offset += 512 + Math.ceil(size / 512) * 512;
    }
    expect(names).toEqual(["upasanadb/registration.bson", "upasanadb/registration.metadata.json"]);
    expect({ collections, documents }).toEqual({ collections: 1, documents: 1 });
    expect(tar.length % 512).toBe(0);
  });
});

describe("runBackup", () => {
  const old = (iso: string) => ({
    Key: backupKey("db-backups/", "upasanadb", at(iso)),
    LastModified: at(iso),
  });

  it("uploads first, then trims to the last three days", async () => {
    // Ten copies, the oldest from a day long before the new one's, so this does not hang on
    // the date the suite runs.
    s3.objects = Array.from({ length: 10 }, (_, i) =>
      old(`2026-01-${String(10 + i).padStart(2, "0")}T06:00:00Z`)
    );
    const result = await runBackup(backupConfig()!);
    expect(s3.calls[0]).toMatch(/^put /);
    // Eleven with the new one: the oldest two go, the newest nine stay.
    expect(result.deleted).toEqual([
      "db-backups/upasanadb-2026-01-11T06-00-00Z.tar.gz",
      "db-backups/upasanadb-2026-01-10T06-00-00Z.tar.gz",
    ]);
    expect(s3.objects).toHaveLength(9);
    expect(s3.objects.map(object => object.Key)).toContain(result.key);
  });

  it("deletes nothing when the upload fails", async () => {
    s3.objects = [old("2026-01-29T06:00:00Z"), old("2026-01-29T18:00:00Z")];
    s3.failPut = true;
    await expect(runBackup(backupConfig()!)).rejects.toThrow("upload refused");
    expect(s3.calls.some(call => call.startsWith("delete"))).toBe(false);
    expect(s3.objects).toHaveLength(2);
  });

  it("does nothing when there is a backup since the latest backup time", async () => {
    s3.objects = [old("2026-01-29T14:01:00+05:30")];
    expect(await backupIfDue(backupConfig()!, at("2026-01-29T21:59:00+05:30"))).toBeNull();
    expect(s3.calls).toEqual(["list"]);
  });
});

describe("backupConfig", () => {
  it("is off until all four R2 values are set", () => {
    vi.stubEnv("R2_BUCKET", "");
    expect(backupConfig()).toBeNull();
  });
  it("normalises the folder to one trailing slash", () => {
    vi.stubEnv("BACKUP_PREFIX", "/backups/prod/");
    expect(backupConfig()!.prefix).toBe("backups/prod/");
  });
});

describe("backupConfigs (second account)", () => {
  it("is only the first account until all four R2_BACKUP2_ values are set", () => {
    vi.stubEnv("R2_BACKUP2_ACCOUNT_ID", "acct2");
    vi.stubEnv("R2_BACKUP2_ACCESS_KEY_ID", "id2");
    vi.stubEnv("R2_BACKUP2_SECRET_ACCESS_KEY", "secret2");
    expect(backupConfigs().map(config => config.bucket)).toEqual(["upasana"]);
  });
  it("adds the second account's bucket when it is configured", () => {
    vi.stubEnv("R2_BACKUP2_ACCOUNT_ID", "acct2");
    vi.stubEnv("R2_BACKUP2_ACCESS_KEY_ID", "id2");
    vi.stubEnv("R2_BACKUP2_SECRET_ACCESS_KEY", "secret2");
    vi.stubEnv("R2_BACKUP2_BUCKET", "registration-backups");
    expect(backupConfigs().map(config => config.bucket)).toEqual([
      "upasana",
      "registration-backups",
    ]);
  });
  it("can be the second account alone", () => {
    vi.stubEnv("R2_BUCKET", "");
    vi.stubEnv("R2_BACKUP2_ACCOUNT_ID", "acct2");
    vi.stubEnv("R2_BACKUP2_ACCESS_KEY_ID", "id2");
    vi.stubEnv("R2_BACKUP2_SECRET_ACCESS_KEY", "secret2");
    vi.stubEnv("R2_BACKUP2_BUCKET", "registration-backups");
    expect(backupConfigs().map(config => config.label)).toEqual(["R2 (second account)"]);
  });
});
