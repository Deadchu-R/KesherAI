/**
 * A scanned PDF's pages as pictures (design ScannedPdf, students part 29 #8): Windows renders them with its own PDF
 * reader (Windows.Data.Pdf), so the pages can then be read by Windows' OCR or the vision model. Windows only.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A page is drawn at most this many times as tall as it is wide asked for: a very tall page is drawn narrower. */
const MAX_TALL = 4;

/**
 * The size a page is drawn at for a target width (keeps the page's own ratio; a very tall page comes out narrower).
 *
 * @param pageWidth - The page's width in points.
 * @param pageHeight - The page's height in points.
 * @param width - The width to draw at, in pixels.
 * @returns The width and height in pixels, or undefined when the page has no size.
 */
export function pageRenderSize(pageWidth: number, pageHeight: number, width: number): { width: number; height: number } | undefined {
  if (!(pageWidth > 0) || !(pageHeight > 0) || !(width > 0)) return undefined;
  const w = Math.max(1, Math.floor(Math.min(width, (width * MAX_TALL * pageWidth) / pageHeight)));
  return { width: w, height: Math.max(1, Math.floor((pageHeight * w) / pageWidth)) };
}

/**
 * The PowerShell script that draws the pages. Only integers are put into it; the file and the output folder reach it
 * through the environment (KESHER_PDF, KESHER_OUT).
 *
 * @param max - The most pages to draw.
 * @param only - The 1-based page numbers to draw; the first pages when absent.
 * @param width - The width to draw each page at, in pixels.
 * @returns The script, for `powershell.exe -Command`.
 */
export function renderScript(max: number, only: readonly number[] | undefined, width: number): string {
  const most = Math.max(1, Math.floor(max));
  const w = Math.max(1, Math.floor(width));
  return [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
    "$m=[System.WindowsRuntimeSystemExtensions].GetMethods()|?{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1}",
    "$asOp=($m|?{$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'})[0]",
    "$asAct=($m|?{$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'})[0]",
    "function Await($op,$t){$task=$asOp.MakeGenericMethod($t).Invoke($null,@($op));$task.Wait(-1)|Out-Null;$task.Result}",
    "function AwaitA($a){$task=$asAct.Invoke($null,@($a));$task.Wait(-1)|Out-Null}",
    "[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Storage.StorageFolder,Windows.Storage,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]|Out-Null",
    "$f=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:KESHER_PDF)) ([Windows.Storage.StorageFile])",
    "$doc=Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($f)) ([Windows.Data.Pdf.PdfDocument])",
    "$dir=Await ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($env:KESHER_OUT)) ([Windows.Storage.StorageFolder])",
    `$n=[Math]::Min([int]$doc.PageCount,${most})`,
    // The pages to draw: the router's list (0-based, only integers reach the script) or the first $n.
    `$ids=@(${only ? only.filter((p) => Number.isInteger(p) && p >= 1).slice(0, most).map((p) => p - 1).join(",") || "-1" : "0..($n-1)"})`,
    `foreach($i in $ids){if($i -lt 0 -or $i -ge [int]$doc.PageCount){continue};$p=$doc.GetPage($i);$o=[Windows.Data.Pdf.PdfPageRenderOptions]::new();$w=[double]$p.Size.Width;if($w -gt 0){$h=[double]$p.Size.Height;$dw=[double]${w};if($h -gt 0){$dw=[Math]::Max(1.0,[Math]::Min($dw,[Math]::Floor($dw*${MAX_TALL}*$w/$h)))};$o.DestinationWidth=[uint32]$dw;$o.DestinationHeight=[uint32][Math]::Max(1.0,[Math]::Floor($h*$dw/$w))};$out=Await ($dir.CreateFileAsync("p$i.png",[Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile]);$s=Await ($out.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream]);AwaitA ($p.RenderToStreamAsync($s,$o));$s.Dispose();$p.Dispose()}`,
    "[Console]::Out.Write([string]$doc.PageCount)",
  ].join(";");
}

/**
 * Draws PDF pages as PNG pictures with Windows' own PDF reader (Windows only).
 *
 * @param pdf - The PDF file's bytes.
 * @param max - The most pages to draw.
 * @param only - The 1-based page numbers to draw; the first pages when absent.
 * @param width - The width to draw each page at, in pixels.
 * @param timeoutMs - How long Windows may take before the run is stopped.
 * @returns The pictures, the page count and the drawn page numbers, or undefined when pages cannot be drawn here.
 */
export async function renderPdfPages(pdf: Buffer, max = 40, only?: readonly number[], width = 1600, timeoutMs = 300_000): Promise<{ pages: Buffer[]; total: number; numbers: number[] } | undefined> {
  if (process.platform !== "win32") return undefined;
  const dir = await mkdtemp(join(tmpdir(), "kesher-pdf-"));
  try {
    const file = join(dir, "in.pdf");
    await writeFile(file, pdf);
    const script = renderScript(max, only, width);
    const out = await new Promise<string>((resolve, reject) =>
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, KESHER_PDF: file, KESHER_OUT: dir }, timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
    );
    const total = Number(out.trim());
    if (!Number.isInteger(total) || total < 1) return undefined;
    const pages: Buffer[] = [];
    const numbers: number[] = [];
    const wanted = only ? only.filter((p) => Number.isInteger(p) && p >= 1 && p <= total).slice(0, max) : Array.from({ length: Math.min(total, max) }, (_, i) => i + 1);
    for (const n of wanted) {
      const png = await readFile(join(dir, `p${n - 1}.png`)).catch(() => undefined);
      if (png) {
        pages.push(png);
        numbers.push(n);
      }
    }
    return pages.length ? { pages, total, numbers } : undefined;
  } catch {
    return undefined;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** A larger PDF gets no page picture (the whole file is read into memory to draw it). */
export const PAGE_PICTURE_LIMIT = 50 * 1024 ** 2;

const pictures = new Map<string, Promise<Buffer | undefined>>();
let drawing: Promise<unknown> = Promise.resolve();

/**
 * Page 1 of a PDF file as a small PNG for a file card. One PDF is drawn at a time (a chat can hold many cards), and
 * the last few answers are kept while the file is unchanged.
 *
 * @param file - The PDF's full path, already checked to be inside the chat's folder.
 * @returns The picture, or undefined when the file is too large or the page cannot be drawn here.
 */
export async function firstPagePicture(file: string): Promise<Buffer | undefined> {
  const st = await stat(file).catch(() => undefined);
  if (!st?.isFile() || st.size > PAGE_PICTURE_LIMIT) return undefined;
  const key = `${file}\n${st.size}\n${st.mtimeMs}`;
  let picture = pictures.get(key);
  if (!picture) {
    picture = drawing.then(async () => (await renderPdfPages(await readFile(file), 1, [1], 720, 30_000))?.pages[0]).catch(() => undefined);
    drawing = picture;
    pictures.set(key, picture);
    if (pictures.size > 16) pictures.delete(pictures.keys().next().value!);
  }
  return picture;
}
