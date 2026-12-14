import { parse, stringify } from "yaml";

export const normalizePath = (path: string) => path;
export const parseYaml = parse;
export const stringifyYaml = stringify;

export class TFile {
  readonly basename: string;
  readonly extension = "md";
  constructor(readonly path: string, public content: string) {
    this.basename = path.split("/").at(-1)?.replace(/\.md$/u, "") ?? "";
  }
}

export class TFolder {
  readonly children: (TFolder | TFile)[] = [];
  constructor(readonly path: string) {}
}

export class FixtureVault {
  private readonly files = new Map<string, TFile>();
  private readonly folders = new Map<string, TFolder>();
  readonly reads: string[] = [];
  remainingRecordWrites = Infinity;

  getFileByPath = (path: string) => this.files.get(path) ?? null;
  getFolderByPath = (path: string) => this.folders.get(path) ?? null;
  read = async (file: TFile) => { this.reads.push(file.path); return file.content; };
  cachedRead = this.read;

  async createFolder(path: string) {
    if (this.folders.has(path)) throw new Error("already exists");
    const folder = new TFolder(path);
    this.folders.set(path, folder);
    this.folders.get(path.slice(0, path.lastIndexOf("/")))?.children.push(folder);
    return folder;
  }

  async create(path: string, content: string) {
    if (this.files.has(path)) throw new Error("already exists");
    this.tryWrite(path);
    const parent = this.folders.get(path.slice(0, path.lastIndexOf("/")));
    if (!parent) throw new Error(`missing parent: ${path}`);
    const file = new TFile(path, content);
    this.files.set(path, file);
    parent.children.push(file);
    return file;
  }

  async process(file: TFile, update: (content: string) => string) {
    const next = update(file.content);
    if (next !== file.content) this.tryWrite(file.path);
    file.content = next;
    return file.content;
  }

  private tryWrite(path: string) {
    if (path.startsWith("Work Ledger/Records/") && this.remainingRecordWrites-- <= 0) throw new Error("simulated write failure");
  }
}
