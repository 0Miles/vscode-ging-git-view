import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

/** A request the feed answered, as it arrived: the file asked for (the URL's
 *  path, decoded, without its leading `/` and its query) and its `Range`. */
export type FeedRequest = { method: string; file: string; range: string | null };

export type UpdateFeed = {
  /** The generic provider's base URL: `http://127.0.0.1:<port>/`. */
  url: string;
  /** Every request so far, in the order they arrived. */
  requests: FeedRequest[];
  close(): Promise<void>;
};

export type UpdateFeedOptions = {
  /** The folder an electron-builder build wrote: its channel file
   *  (`latest.yml`, `latest-linux.yml`) and the installer it points at. */
  dir: string;
  /** The port the build being updated was given (localFeedConfig.js); by
   *  default one the system picks. */
  port?: number;
  /** Serve the channel files with every sha512 replaced by another
   *  (`withWrongSha512`): the installer no longer matches them. */
  wrongSha512?: boolean;
};

/** Whether `file` is a channel file, which electron-updater asks for first:
 *  `latest.yml` on Windows, `latest-linux.yml` on Linux. */
export const isChannelFile = (file: string): boolean => /^latest(?:-[\w-]+)?\.yml$/.test(file);

/** The files a channel file points the updater at (its `files` entries'
 *  `url` and its `path`), each once, in the order they appear. */
export function updateFiles(yml: string): string[] {
  const names = [...yml.matchAll(/^\s*(?:-\s+url|path):\s*(.+?)\s*$/gm)].map(([, value]) =>
    value!.replace(/^(["'])(.*)\1$/, "$2")
  );
  return [...new Set(names)];
}

/** A sha512 that is not the installer's: of a text that is not it. In base64,
 *  as electron-builder writes the installer's. */
const WRONG_SHA512 = createHash("sha512").update("not the update").digest("base64");

/** `yml` with every sha512 in it replaced by WRONG_SHA512, all else kept. */
export const withWrongSha512 = (yml: string): string =>
  yml.replaceAll(/^(\s*sha512:\s*).*$/gm, `$1${WRONG_SHA512}`);

/**
 * The update E2E's feed (#712): a generic provider's server for the folder
 * `dir`, as electron-updater reads one — the channel file, then the
 * installer it names. Bound to 127.0.0.1 (ADR-0032: the network is local
 * only). Only the folder's own files are served; anything else, a blockmap
 * of a version the folder does not have say, is a 404, and kept all the same.
 *
 * A `Range` is answered with the whole file, and no `Accept-Ranges` is ever
 * sent: electron-updater then gives up on a differential download and
 * downloads the whole installer, which is checked against the channel file's
 * sha512 either way. Each update is thus one plain download, the same each
 * run.
 */
export async function startUpdateFeed({
  dir,
  port = 0,
  wrongSha512 = false
}: UpdateFeedOptions): Promise<UpdateFeed> {
  const requests: FeedRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://feed");
    const file = decodeURIComponent(pathname).replace(/^\//, "");
    const range = req.headers.range ?? null;
    requests.push({ method: req.method ?? "", file, range });
    req.resume();
    const own = file !== "" && path.basename(file) === file && file !== "." && file !== "..";
    let body: Buffer | null = null;
    if (own && (req.method === "GET" || req.method === "HEAD")) {
      body = await readFile(path.join(dir, file)).catch(() => null);
    }
    if (body === null) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found\n");
      return;
    }
    if (wrongSha512 && isChannelFile(file)) {
      body = Buffer.from(withWrongSha512(body.toString("utf8")));
    }
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": body.length,
      "Cache-Control": "no-store"
    });
    res.end(req.method === "HEAD" ? undefined : body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        // The updater may hold a keep-alive connection open.
        server.closeAllConnections();
        server.close(() => resolve());
      })
  };
}
