/**
 * Minimal zero-dependency TOML v1.0 subset parser for declarative skill and
 * team manifests (`skill.toml`, `team.toml`).
 *
 * Supports:
 * - Comments (`# ...`) and blank lines
 * - Bare keys (`[A-Za-z0-9_-]+`), quoted keys (`"..."`, `'...'`), dotted keys
 * - Tables (`[a.b]`) and array of tables (`[[a.b]]`)
 * - Basic strings (`"..."`) with standard escapes and literal strings (`'...'`)
 * - Multiline basic (`"""..."""`) and literal (`'''...'''`) strings
 * - Booleans (`true` / `false`), integers and floats (with `_` separators)
 * - Arrays (including multiline arrays with trailing commas and comments)
 * - Inline tables (`{ key = value, ... }`)
 */

/** A parsed TOML value. */
export type TomlValue = string | number | boolean | TomlValue[] | TomlTable;

/** A parsed TOML table (plain object mapping keys to values). */
export interface TomlTable {
  [key: string]: TomlValue;
}

/** Syntax error thrown when a TOML document cannot be parsed. */
export class TomlParseError extends Error {
  /**
   * Creates a parse error annotated with the 1-based line number.
   *
   * @param message - Description of the syntax problem.
   * @param line - 1-based source line where the error occurred.
   */
  constructor(
    message: string,
    public readonly line: number,
  ) {
    super(`TOML parse error at line ${line}: ${message}`);
    this.name = "TomlParseError";
  }
}

class TomlParser {
  private pos = 0;
  private line = 1;
  private readonly len: number;

  constructor(private readonly src: string) {
    this.len = src.length;
  }

  parse(): TomlTable {
    const root: TomlTable = Object.create(null) as TomlTable;
    let current: TomlTable = root;
    const explicitTables = new Set<object>();
    const arrayTables = new Set<object>();

    while (this.pos < this.len) {
      this.skipWsAndComments(true);
      if (this.pos >= this.len) break;

      const ch = this.src[this.pos]!;
      if (ch === "[") {
        const isArrayTable = this.src[this.pos + 1] === "[";
        this.advance(isArrayTable ? 2 : 1);
        this.skipInlineWs();
        const path = this.parseKeyPath();
        this.skipInlineWs();
        if (isArrayTable) {
          this.expect("]]");
        } else {
          this.expect("]");
        }
        this.skipInlineWs();
        this.expectCommentOrEol();
        if (isArrayTable) {
          current = this.ensureArrayTable(root, path, arrayTables);
        } else {
          current = this.ensureTable(root, path, explicitTables, arrayTables);
        }
        continue;
      }

      const keyLine = this.line;
      const keyPath = this.parseKeyPath();
      this.skipInlineWs();
      this.expect("=");
      this.skipInlineWs();
      const value = this.parseValue();
      this.skipInlineWs();
      this.expectCommentOrEol();
      this.assignKeyPath(current, keyPath, value, keyLine);
    }

    return toPlainObject(root) as TomlTable;
  }

  private advance(count = 1): void {
    for (let i = 0; i < count && this.pos < this.len; i++) {
      if (this.src[this.pos] === "\n") this.line++;
      this.pos++;
    }
  }

  private skipInlineWs(): void {
    while (this.pos < this.len) {
      const ch = this.src[this.pos];
      if (ch === " " || ch === "\t") this.pos++;
      else break;
    }
  }

  private skipWsAndComments(allowNewlines: boolean): void {
    while (this.pos < this.len) {
      const ch = this.src[this.pos];
      if (ch === " " || ch === "\t" || (allowNewlines && (ch === "\n" || ch === "\r"))) {
        this.advance();
      } else if (ch === "#") {
        while (this.pos < this.len && this.src[this.pos] !== "\n") this.pos++;
      } else {
        break;
      }
    }
  }

  private expect(token: string): void {
    if (!this.src.startsWith(token, this.pos)) {
      throw new TomlParseError(`expected '${token}'`, this.line);
    }
    this.advance(token.length);
  }

  private expectCommentOrEol(): void {
    if (this.pos >= this.len) return;
    const ch = this.src[this.pos];
    if (ch === "#") {
      while (this.pos < this.len && this.src[this.pos] !== "\n") this.pos++;
    }
    if (this.pos >= this.len) return;
    if (this.src[this.pos] === "\r") this.pos++;
    if (this.pos >= this.len) return;
    if (this.src[this.pos] === "\n") {
      this.advance();
      return;
    }
    throw new TomlParseError(`unexpected trailing character '${this.src[this.pos]}'`, this.line);
  }

  private parseKeyPath(): string[] {
    const parts: string[] = [];
    while (true) {
      this.skipInlineWs();
      parts.push(this.parseKey());
      this.skipInlineWs();
      if (this.src[this.pos] === ".") {
        this.pos++;
        continue;
      }
      break;
    }
    return parts;
  }

  private parseKey(): string {
    const ch = this.src[this.pos];
    if (ch === '"') return this.parseBasicString(false);
    if (ch === "'") return this.parseLiteralString(false);
    const start = this.pos;
    while (this.pos < this.len && /[A-Za-z0-9_-]/.test(this.src[this.pos]!)) this.pos++;
    if (this.pos === start) throw new TomlParseError("expected key", this.line);
    return this.src.slice(start, this.pos);
  }

  private parseValue(): TomlValue {
    if (this.pos >= this.len) throw new TomlParseError("expected value", this.line);
    const ch = this.src[this.pos]!;
    if (ch === '"') {
      return this.parseBasicString(this.src.startsWith('"""', this.pos));
    }
    if (ch === "'") {
      return this.parseLiteralString(this.src.startsWith("'''", this.pos));
    }
    if (ch === "[") return this.parseArray();
    if (ch === "{") return this.parseInlineTable();

    const start = this.pos;
    while (this.pos < this.len && !/[\s,#\]}]/.test(this.src[this.pos]!)) this.pos++;
    const raw = this.src.slice(start, this.pos);
    if (!raw) throw new TomlParseError("expected value", this.line);

    if (raw === "true") return true;
    if (raw === "false") return false;
    return this.parseNumber(raw);
  }

  private parseNumber(raw: string): number {
    const clean = raw.replaceAll("_", "");
    if (/^[+-]?0x[0-9a-fA-F]+$/.test(clean)) return Number.parseInt(clean, 16);
    if (/^[+-]?0o[0-7]+$/.test(clean)) {
      const sign = clean.startsWith("-") ? -1 : 1;
      return sign * Number.parseInt(clean.replace(/^[+-]?0o/, ""), 8);
    }
    if (/^[+-]?0b[01]+$/.test(clean)) {
      const sign = clean.startsWith("-") ? -1 : 1;
      return sign * Number.parseInt(clean.replace(/^[+-]?0b/, ""), 2);
    }
    if (/^[+-]?\d+$/.test(clean)) return Number.parseInt(clean, 10);
    if (/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(clean)) {
      const n = Number(clean);
      if (Number.isFinite(n)) return n;
    }
    throw new TomlParseError(`invalid scalar value '${raw}'`, this.line);
  }

  private parseBasicString(multiline: boolean): string {
    const delim = multiline ? '"""' : '"';
    const startLine = this.line;
    this.advance(delim.length);
    if (multiline) {
      if (this.src[this.pos] === "\r" && this.src[this.pos + 1] === "\n") this.advance(2);
      else if (this.src[this.pos] === "\n") this.advance(1);
    }

    let out = "";
    while (this.pos < this.len) {
      if (multiline && this.src.startsWith('"""', this.pos)) {
        // Handle up to two extra quotes immediately before the closing delimiter.
        let quotes = 0;
        while (this.src[this.pos + quotes] === '"') quotes++;
        if (quotes >= 3 && quotes <= 5) {
          out += '"'.repeat(quotes - 3);
          this.advance(quotes);
          return out;
        }
        out += '"'.repeat(quotes);
        this.advance(quotes);
        continue;
      }
      const ch = this.src[this.pos]!;
      if (!multiline && ch === '"') {
        this.pos++;
        return out;
      }
      if (!multiline && (ch === "\n" || ch === "\r")) {
        throw new TomlParseError("unterminated string", startLine);
      }
      if (ch === "\\") {
        this.pos++;
        if (this.pos >= this.len) throw new TomlParseError("unterminated escape sequence", this.line);
        const esc = this.src[this.pos]!;
        if (multiline && (esc === "\n" || esc === "\r" || esc === " " || esc === "\t")) {
          // Line-ending backslash trims whitespace and newlines.
          while (this.pos < this.len && /[ \t\r\n]/.test(this.src[this.pos]!)) this.advance();
          continue;
        }
        out += this.decodeEscape(esc);
        continue;
      }
      out += ch;
      this.advance();
    }
    throw new TomlParseError("unterminated string", startLine);
  }

  private decodeEscape(esc: string): string {
    this.advance();
    switch (esc) {
      case "b": return "\b";
      case "t": return "\t";
      case "n": return "\n";
      case "f": return "\f";
      case "r": return "\r";
      case '"': return '"';
      case "\\": return "\\";
      case "u": return this.parseUnicodeEscape(4);
      case "U": return this.parseUnicodeEscape(8);
      default: throw new TomlParseError(`unknown escape '\\${esc}'`, this.line);
    }
  }

  private parseUnicodeEscape(digits: number): string {
    const hex = this.src.slice(this.pos, this.pos + digits);
    if (hex.length !== digits || !/^[0-9a-fA-F]+$/.test(hex)) {
      throw new TomlParseError(`invalid unicode escape '\\u${hex}'`, this.line);
    }
    this.pos += digits;
    const code = Number.parseInt(hex, 16);
    if (code > 0x10ffff) throw new TomlParseError("unicode code point out of range", this.line);
    return String.fromCodePoint(code);
  }

  private parseLiteralString(multiline: boolean): string {
    const delim = multiline ? "'''" : "'";
    const startLine = this.line;
    this.advance(delim.length);
    if (multiline) {
      if (this.src[this.pos] === "\r" && this.src[this.pos + 1] === "\n") this.advance(2);
      else if (this.src[this.pos] === "\n") this.advance(1);
    }
    const end = this.src.indexOf(delim, this.pos);
    if (end < 0) throw new TomlParseError("unterminated literal string", startLine);
    const slice = this.src.slice(this.pos, end);
    if (!multiline && /[\r\n]/.test(slice)) throw new TomlParseError("unterminated literal string", startLine);
    this.advance(end - this.pos + delim.length);
    return slice;
  }

  private parseArray(): TomlValue[] {
    const startLine = this.line;
    this.advance();
    const items: TomlValue[] = [];
    while (true) {
      this.skipWsAndComments(true);
      if (this.pos >= this.len) throw new TomlParseError("unterminated array", startLine);
      if (this.src[this.pos] === "]") {
        this.pos++;
        return items;
      }
      items.push(this.parseValue());
      this.skipWsAndComments(true);
      if (this.src[this.pos] === ",") {
        this.pos++;
        continue;
      }
      if (this.src[this.pos] === "]") {
        this.pos++;
        return items;
      }
      throw new TomlParseError("expected ',' or ']' in array", this.line);
    }
  }

  private parseInlineTable(): TomlTable {
    const startLine = this.line;
    this.advance();
    const table: TomlTable = Object.create(null) as TomlTable;
    this.skipInlineWs();
    if (this.src[this.pos] === "}") {
      this.pos++;
      return table;
    }
    while (true) {
      this.skipInlineWs();
      if (this.pos >= this.len) throw new TomlParseError("unterminated inline table", startLine);
      const keyPath = this.parseKeyPath();
      this.skipInlineWs();
      this.expect("=");
      this.skipInlineWs();
      const val = this.parseValue();
      this.assignKeyPath(table, keyPath, val);
      this.skipInlineWs();
      if (this.src[this.pos] === ",") {
        this.pos++;
        continue;
      }
      if (this.src[this.pos] === "}") {
        this.pos++;
        return table;
      }
      throw new TomlParseError("expected ',' or '}' in inline table", this.line);
    }
  }

  private assignKeyPath(target: TomlTable, path: string[], value: TomlValue, line = this.line): void {
    let cursor = target;
    for (let i = 0; i < path.length - 1; i++) {
      const key = path[i]!;
      const existing = cursor[key];
      if (existing === undefined) {
        const next: TomlTable = Object.create(null) as TomlTable;
        cursor[key] = next;
        cursor = next;
      } else if (isTable(existing)) {
        cursor = existing;
      } else {
        throw new TomlParseError(`cannot nest key under non-table '${key}'`, line);
      }
    }
    const leaf = path[path.length - 1]!;
    if (Object.prototype.hasOwnProperty.call(cursor, leaf)) {
      throw new TomlParseError(`duplicate key '${leaf}'`, line);
    }
    cursor[leaf] = value;
  }

  private ensureTable(
    root: TomlTable,
    path: string[],
    explicitTables: Set<object>,
    arrayTables: Set<object>,
  ): TomlTable {
    let cursor = root;
    for (const key of path) {
      const existing = cursor[key];
      if (existing === undefined) {
        const next: TomlTable = Object.create(null) as TomlTable;
        cursor[key] = next;
        cursor = next;
      } else if (Array.isArray(existing) && arrayTables.has(existing)) {
        const last = existing[existing.length - 1];
        if (!isTable(last)) throw new TomlParseError(`expected table in array '${key}'`, this.line);
        cursor = last;
      } else if (isTable(existing)) {
        cursor = existing;
      } else {
        throw new TomlParseError(`key '${key}' is not a table`, this.line);
      }
    }
    if (explicitTables.has(cursor)) {
      throw new TomlParseError(`table '[${path.join(".")}]' defined twice`, this.line);
    }
    explicitTables.add(cursor);
    return cursor;
  }

  private ensureArrayTable(root: TomlTable, path: string[], arrayTables: Set<object>): TomlTable {
    let cursor = root;
    for (let i = 0; i < path.length - 1; i++) {
      const key = path[i]!;
      const existing = cursor[key];
      if (existing === undefined) {
        const next: TomlTable = Object.create(null) as TomlTable;
        cursor[key] = next;
        cursor = next;
      } else if (Array.isArray(existing) && arrayTables.has(existing)) {
        const last = existing[existing.length - 1];
        if (!isTable(last)) throw new TomlParseError(`expected table in array '${key}'`, this.line);
        cursor = last;
      } else if (isTable(existing)) {
        cursor = existing;
      } else {
        throw new TomlParseError(`key '${key}' is not a table`, this.line);
      }
    }
    const leaf = path[path.length - 1]!;
    let arr = cursor[leaf];
    if (arr === undefined) {
      const created: TomlValue[] = [];
      arrayTables.add(created);
      cursor[leaf] = created;
      arr = created;
    } else if (!Array.isArray(arr) || !arrayTables.has(arr)) {
      throw new TomlParseError(`key '${leaf}' is not an array of tables`, this.line);
    }
    const entry: TomlTable = Object.create(null) as TomlTable;
    arr.push(entry);
    return entry;
  }
}

function isTable(v: unknown): v is TomlTable {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function toPlainObject(value: TomlValue): TomlValue {
  if (Array.isArray(value)) return value.map(toPlainObject);
  if (isTable(value)) {
    const out: TomlTable = {};
    for (const [k, v] of Object.entries(value)) out[k] = toPlainObject(v);
    return out;
  }
  return value;
}

/**
 * Parses a TOML document string into a plain JavaScript object.
 *
 * @param text - TOML document source text.
 * @returns Parsed root table.
 * @throws {TomlParseError} When the input contains invalid TOML syntax.
 */
export function parseToml(text: string): TomlTable {
  const clean = text.startsWith("\uFEFF") ? text.slice(1) : text;
  return new TomlParser(clean).parse();
}
