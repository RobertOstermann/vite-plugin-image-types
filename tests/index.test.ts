import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { Logger, Plugin, ResolvedConfig, ViteDevServer } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Options } from "../src/index.ts";
import { imageTypes } from "../src/index.ts";

const svg = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"></svg>`;

const createLogger = () =>
  ({
    info: vi.fn(),
    warn: vi.fn(),
    warnOnce: vi.fn(),
    error: vi.fn(),
    clearScreen: vi.fn(),
    hasErrorLogged: vi.fn(),
    hasWarned: false,
  }) as unknown as Logger;

type Hook = (...args: unknown[]) => unknown;
const call = (plugin: Plugin, hook: keyof Plugin, ...args: unknown[]) =>
  (plugin[hook] as Hook).apply({}, args);

let root: string;
let publicDir: string;
let logger: Logger;
let outputFile: string;

const writeImage = (relativePath: string, content = svg(10, 20)) => {
  const filePath = path.join(publicDir, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  return filePath;
};

const output = () => fs.readFileSync(outputFile, "utf8");

const setup = (
  options: Options = {},
  command: "build" | "serve" = "build",
  publicDirOverride?: string | false,
) => {
  const plugin = imageTypes({ logLevel: "none", ...options });
  logger = createLogger();
  call(plugin, "configResolved", {
    root,
    // Vite resolves `publicDir: false` to an empty string
    publicDir:
      publicDirOverride === false ? "" : (publicDirOverride ?? publicDir),
    command,
    logger,
  } as unknown as ResolvedConfig);
  return plugin;
};

const waitForRegeneration = () =>
  new Promise((resolve) => setTimeout(resolve, 50));

const regenerations = () =>
  vi
    .mocked(logger.info)
    .mock.calls.filter(([message]) => String(message).includes("regenerating"))
    .length;

const devServer = (plugin: Plugin) => {
  const send = vi.fn();
  call(plugin, "configureServer", { ws: { send } } as unknown as ViteDevServer);
  return send;
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "image-types-"));
  publicDir = path.join(root, "public");
  outputFile = path.join(root, "src/types/ImagePaths.ts");
  fs.mkdirSync(publicDir);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("generated types", () => {
  it("writes a union of image paths", async () => {
    writeImage("logo.svg");
    writeImage("icons/home.svg");
    writeImage("notes.txt", "not an image");

    await call(setup(), "buildStart");

    expect(output()).toBe(
      `export type ImagePath = "/icons/home.svg" | "/logo.svg"\n`,
    );
  });

  it("writes `never` when there are no images", async () => {
    await call(setup(), "buildStart");

    expect(output()).toBe(`export type ImagePath = never\n`);
  });

  it("escapes quotes in file names", async () => {
    writeImage("chef's-kiss.svg");
    writeImage('say-"hi".svg');

    await call(setup({ exportImageInformation: true }), "buildStart");

    const code = output();
    expect(code).toContain(`"/chef's-kiss.svg"`);
    expect(code).toContain(`"/say-\\"hi\\".svg"`);
    expect(code).toContain(`title: "chef's-kiss.svg"`);
  });

  it("sorts paths regardless of creation order", async () => {
    writeImage("zebra.svg");
    writeImage("b/apple.svg");
    writeImage("alpha.svg");

    await call(setup(), "buildStart");

    expect(output()).toBe(
      `export type ImagePath = "/alpha.svg" | "/b/apple.svg" | "/zebra.svg"\n`,
    );
  });
});

describe("image information", () => {
  it("formats aspect ratios with spaces", async () => {
    writeImage("tall.svg", svg(10, 20));

    await call(setup({ exportImageInformation: true }), "buildStart");

    expect(output()).toContain(`aspectRatio: "10 / 20"`);
  });

  it("falls back to 1 / 1 when dimensions can't be read", async () => {
    writeImage("broken.svg", `<svg xmlns="http://www.w3.org/2000/svg"></svg>`);

    await call(setup({ exportImageInformation: true }), "buildStart");

    expect(output()).toContain(`aspectRatio: "1 / 1"`);
  });
});

describe("excludeDirs", () => {
  it("excludes directories by exact name", async () => {
    writeImage("keep/a.svg");
    writeImage("drafts/b.svg");
    writeImage("nested/drafts/c.svg");

    await call(setup({ excludeDirs: ["drafts"] }), "buildStart");

    expect(output()).toBe(`export type ImagePath = "/keep/a.svg"\n`);
  });

  it("treats names literally, not as regular expressions", async () => {
    writeImage("v1.0/a.svg");
    writeImage("v1x0/b.svg");
    writeImage("(old)/c.svg");

    await call(setup({ excludeDirs: ["v1.0", "(old)"] }), "buildStart");

    expect(output()).toBe(`export type ImagePath = "/v1x0/b.svg"\n`);
  });
});

describe("writing the output file", () => {
  it("leaves the file untouched when nothing changed", async () => {
    writeImage("logo.svg");
    const plugin = setup();

    await call(plugin, "buildStart");
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(outputFile, past, past);
    const before = fs.statSync(outputFile).mtimeMs;

    await call(plugin, "buildStart");

    expect(fs.statSync(outputFile).mtimeMs).toBe(before);
  });

  it("reloads the dev server only when the types change", async () => {
    writeImage("logo.svg");
    const plugin = setup({ watchMode: "vite", debounceMs: 0 }, "serve");
    const send = devServer(plugin);
    await call(plugin, "buildStart");

    // An edited image keeps the same path, so the types do not change
    const logo = writeImage("logo.svg", svg(30, 30));
    await call(plugin, "watchChange", logo, { event: "update" });
    await waitForRegeneration();
    expect(send).not.toHaveBeenCalled();

    // A new image adds a path
    const added = writeImage("new.svg");
    await call(plugin, "watchChange", added, { event: "create" });
    await waitForRegeneration();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ type: "full-reload" });
    expect(output()).toContain(`"/new.svg"`);

    call(plugin, "buildEnd");
  });

  it("regenerates when an image is deleted", async () => {
    const logo = writeImage("logo.svg");
    writeImage("other.svg");
    const plugin = setup({ watchMode: "vite", debounceMs: 0 }, "serve");
    const send = devServer(plugin);
    await call(plugin, "buildStart");
    expect(output()).toContain(`"/logo.svg"`);

    fs.rmSync(logo);
    await call(plugin, "watchChange", logo, { event: "delete" });
    await waitForRegeneration();

    expect(send).toHaveBeenCalledWith({ type: "full-reload" });
    expect(output()).not.toContain(`"/logo.svg"`);
    expect(output()).toContain(`"/other.svg"`);

    call(plugin, "buildEnd");
  });
});

describe("public directory", () => {
  it("does nothing when Vite has no public directory", async () => {
    writeImage("logo.svg");
    const plugin = setup(
      { logLevel: "info", watchMode: "vite", debounceMs: 0 },
      "serve",
      false,
    );
    const send = devServer(plugin);

    await call(plugin, "buildStart");
    await call(plugin, "watchChange", path.join(root, "src/main.svg"), {
      event: "create",
    });
    await waitForRegeneration();

    expect(fs.existsSync(outputFile)).toBe(false);
    expect(regenerations()).toBe(0);
    expect(send).not.toHaveBeenCalled();
    call(plugin, "buildEnd");
  });

  it("ignores changes in a sibling folder whose name starts with imageDir", async () => {
    writeImage("img/logo.svg");
    const plugin = setup(
      { imageDir: "img", logLevel: "info", watchMode: "vite", debounceMs: 0 },
      "serve",
    );
    const send = devServer(plugin);
    await call(plugin, "buildStart");

    const sibling = writeImage("img-old/other.svg");
    await call(plugin, "watchChange", sibling, { event: "create" });
    await waitForRegeneration();

    expect(regenerations()).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(output()).toBe(`export type ImagePath = "/img/logo.svg"\n`);
    call(plugin, "buildEnd");
  });

  it("accepts imageDir with a trailing slash", async () => {
    writeImage("img/logo.svg");
    const plugin = setup(
      { imageDir: "img/", watchMode: "vite", debounceMs: 0 },
      "serve",
    );
    const send = devServer(plugin);
    await call(plugin, "buildStart");

    const added = writeImage("img/new.svg");
    await call(plugin, "watchChange", added, { event: "create" });
    await waitForRegeneration();

    expect(send).toHaveBeenCalledTimes(1);
    call(plugin, "buildEnd");
  });
});

describe("errors", () => {
  it("logs instead of throwing when the output folder can't be created", async () => {
    writeImage("logo.svg");
    // A file where the output folder should be makes mkdir fail
    fs.writeFileSync(path.join(root, "src"), "");
    const plugin = setup({ logLevel: "error" });

    await expect(call(plugin, "buildStart")).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("Error generating image types"),
      expect.anything(),
    );
  });

  it("keeps the dev server alive when a regeneration fails", async () => {
    writeImage("logo.svg");
    const plugin = setup(
      { logLevel: "error", watchMode: "vite", debounceMs: 0 },
      "serve",
    );
    const send = devServer(plugin);
    await call(plugin, "buildStart");

    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      fs.rmSync(path.join(root, "src"), { recursive: true });
      fs.writeFileSync(path.join(root, "src"), "");

      const added = writeImage("new.svg");
      await call(plugin, "watchChange", added, { event: "create" });
      await waitForRegeneration();

      expect(unhandled).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
      call(plugin, "buildEnd");
    }
  });

  it("explains which option is invalid", () => {
    expect(() =>
      imageTypes({ debounceMs: "fast" } as unknown as Options),
    ).toThrow(/debounceMs/);
  });
});
