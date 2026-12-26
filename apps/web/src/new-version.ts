import { useEffect, useState } from "react";
import { api } from "./api";

let latest: Promise<string> | null = null;

/** @returns A newer version waiting to be installed, or "" (asked once per app load; the side menu and ☰ share it). */
export function useNewVersion(): string {
  const [version, setVersion] = useState("");
  useEffect(() => {
    latest ??= api<{ newCommits: unknown[]; latestVersion?: string; version: string }>("/api/updates").then(
      (c) => (c.newCommits.length && c.latestVersion && c.latestVersion !== c.version ? c.latestVersion : ""),
      () => "",
    );
    void latest.then(setVersion);
  }, []);
  return version;
}
