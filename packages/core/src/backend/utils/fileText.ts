/* A file's text as an editor gets it, without the decoder itself: the
 * message dispatch reads files through these and must not load iconv-lite,
 * which the tsc-compiled VS Code extension tests cannot resolve from where
 * they run (#703). The decoder is `fileCodec` in commitFileContent.ts, handed
 * in by each host. */

/** The most of a file read for an editor, in bytes: past it the file is not
 *  shown. A diff's two sides travel to the page whole, and Monaco slows to a
 *  crawl long before files this size anyway. */
export const FILE_TEXT_LIMIT = 5 * 1024 * 1024;

/** A file's bytes to text and back, in one encoding (the
 *  `defaultFileEncoding` setting). */
export type FileCodec = {
  decode(bytes: Buffer): string;
  encode(text: string): Buffer;
};

/** The UTF-8 byte order mark, which decoding drops and encoding does not
 *  write back. */
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** Whether `codec` reads `bytes` without loss: its text encodes back to the
 *  same bytes, a leading UTF-8 byte order mark aside. Bytes the encoding has
 *  no character for decode to U+FFFD, which would be written back as that. */
export function decodesLosslessly(codec: FileCodec, bytes: Buffer): boolean {
  const back = codec.encode(codec.decode(bytes));
  if (back.equals(bytes)) return true;
  return (
    bytes.subarray(0, UTF8_BOM.length).equals(UTF8_BOM) &&
    back.equals(bytes.subarray(UTF8_BOM.length))
  );
}
