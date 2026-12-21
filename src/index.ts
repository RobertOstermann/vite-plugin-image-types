import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type { FSWatcher } from "chokidar";
import chokidar from "chokidar";
import type * as ESLintModule from "eslint";
import { imageSizeFromFile } from "image-size/fromFile";
import type * as PrettierModule from "prettier";
import type { Logger, Plugin, ResolvedConfig, ViteDevServer } from "vite";
import { z } from "zod";

/** The file events Vite passes to the `watchChange` hook. */
type WatchChangeEvent = "create" | "update" | "delete";

/** How each watch event reads in the log. */
const WATCH_EVENT_VERBS: Record<WatchChangeEvent, string> = {
  create: "added",
  update: "changed",
  delete: "removed",
};

const PLUGIN_NAME = "vite-plugin-image-types";

const normalizePath = (path: string) => path.replaceAll("\\", "/");

/**
 * Loads a package from the project that uses the plugin, so ESLint and Prettier
 * are the project's own versions and read its config.
 */
const requireFromProject = <T>(root: string, name: string): T => {
  const projectRequire = createRequire(path.posix.join(root, "package.json"));

  try {
    return projectRequire(name) as T;
  } catch (error) {
    throw new Error(
      `Could not load "${name}" from the project. Install it to use this option.`,
      {
        cause: error,
      },
    );
  }
};

interface ImageFile {
  path: string;
  file: string;
}

/**
 * Configuration options for the image types plugin.
 */
export interface Options {
  /**
   * The relative directory (from the public directory) to search for image files.
   * @default ""
   */
  imageDir?: string;

  /**
   * Path to the generated TypeScript file containing image types.
   * @default "src/types/ImagePaths.ts"
   */
  outputFile?: string;

  /**
   * The name of the generated string union type representing all image paths.
   * @default "ImagePath"
   */
  imagePathName?: string;

  /**
   * The name of the generated object type with each image's title, path, and aspect ratio.
   * @default "ImageFile"
   */
  imageInformationName?: string;

  /**
   * Whether to export the image information type along with image paths.
   * @default false
   */
  exportImageInformation?: boolean;

  /**
   * List of directories to exclude from image scanning.
   * @default []
   */
  excludeDirs?: string[];

  /**
   * Allowed image file extensions to include.
   * @default [".png", ".jpg", ".jpeg", ".gif", ".svg", ".ico", ".webp", ".bmp", ".tiff", ".avif"]
   */
  fileExtensions?: string[];

  /**
   * File watching strategy: Vite’s built-in, Chokidar, or a hybrid approach.
   * @default "hybrid"
   */
  watchMode?: "vite" | "chokidar" | "hybrid";

  /**
   * Debounce time in milliseconds for batching updates.
   * @default 250
   */
  debounceMs?: number;

  /**
   * Whether to automatically format the output file using ESLint’s auto-fix.
   * Uses the project's own `eslint`, which must be installed.
   * @default false
   */
  eslintFormat?: boolean;

  /**
   * Whether to format the output file with Prettier.
   * Uses the project's own `prettier`, which must be installed.
   * @default false
   */
  prettierFormat?: boolean;

  /**
   * Log verbosity level.
   * @default "info"
   */
  logLevel?: "none" | "error" | "warn" | "info";
}

const OptionsSchema = z.object({
  imageDir: z.string().optional().default(""),
  outputFile: z.string().optional().default("src/types/ImagePaths.ts"),
  imagePathName: z.string().optional().default("ImagePath"),
  imageInformationName: z.string().optional().default("ImageFile"),
  exportImageInformation: z.boolean().optional().default(false),
  excludeDirs: z.array(z.string()).optional().default([]),
  fileExtensions: z
    .array(z.string())
    .optional()
    .default([
      ".png",
      ".jpg",
      ".jpeg",
      ".gif",
      ".svg",
      ".ico",
      ".webp",
      ".bmp",
      ".tiff",
      ".avif",
    ]),
  watchMode: z
    .enum(["vite", "chokidar", "hybrid"])
    .optional()
    .default("hybrid"),
  debounceMs: z.number().optional().default(250),
  eslintFormat: z.boolean().optional().default(false),
  prettierFormat: z.boolean().optional().default(false),
  logLevel: z
    .enum(["none", "error", "warn", "info"])
    .optional()
    .default("info"),
});

function imageTypes(options: Partial<Options> = {}): Plugin {
  let root = "";
  let publicDir = "";
  let isDev = false;
  let watcher: FSWatcher | null = null;
  let server: ViteDevServer | null = null;
  let logger: Logger | null = null;
  let regenerateTimeout: NodeJS.Timeout | null = null;

  const result = OptionsSchema.safeParse(options);
  if (!result.success) {
    throw new Error(
      `[image-types] ❌ Invalid plugin options:\n${z.prettifyError(result.error)}`,
    );
  }

  const parsedOptions = result.data;

  const {
    imageDir,
    outputFile,
    imagePathName,
    imageInformationName,
    exportImageInformation,
    excludeDirs,
    fileExtensions,
    watchMode,
    debounceMs,
    eslintFormat,
    prettierFormat,
    logLevel,
  } = parsedOptions;

  const log = {
    info: (message: string) => {
      if (logger && logLevel === "info") {
        logger.info(`[image-types] ${message}`, {
          timestamp: true,
        });
      }
    },
    success: (message: string) => {
      if (logger && logLevel === "info") {
        logger.info(`[image-types] ✅ ${message}`, {
          timestamp: true,
        });
      }
    },
    warn: (message: string) => {
      if (logger && ["info", "warn"].includes(logLevel)) {
        logger.warn(`[image-types] ⚠️  ${message}`, {
          timestamp: true,
        });
      }
    },
    error: (message: string, error?: unknown) => {
      if (logger && logLevel !== "none") {
        const detail = error instanceof Error ? `: ${error.message}` : "";
        logger.error(`[image-types] ❌ ${message}${detail}`, {
          timestamp: true,
          error: error instanceof Error ? error : undefined,
        });
      }
    },
  };

  // Absolute image directory without a trailing slash, or null when Vite has no public directory
  const getFullImageDir = (): string | null => {
    if (!publicDir) return null;
    const fullImageDir = imageDir
      ? path.posix.join(publicDir, imageDir)
      : publicDir;
    return fullImageDir.replace(/\/+$/, "");
  };

  // Function to recursively read directories and find image files
  const getImageFiles = (dir: string): ImageFile[] => {
    let results: ImageFile[] = [];

    try {
      const directory = fs.readdirSync(dir);
      directory.forEach((file) => {
        const filePath = path.posix.join(dir, file);
        const stat = fs.statSync(filePath);
        if (stat && stat.isDirectory()) {
          // Exclude specified directories (matched by name, like the watcher)
          if (!excludeDirs.includes(file)) {
            results = results.concat(getImageFiles(filePath));
          }
        } else if (
          fileExtensions.some((ext) => file.toLowerCase().endsWith(ext))
        ) {
          results.push({ path: filePath, file: file });
        }
      });
    } catch (error) {
      log.warn(`Could not read directory ${dir}: ${(error as Error).message}`);
    }

    return results;
  };

  // Debounced regenerate function to avoid excessive regenerations
  const debouncedRegenerate = async (reason: string) => {
    if (regenerateTimeout) {
      clearTimeout(regenerateTimeout);
    }

    regenerateTimeout = setTimeout(async () => {
      try {
        log.info(`🔄 ${reason}, regenerating image types...`);
        const changed = await generateTypes();

        // Reload only when the generated file actually changed
        if (changed && isDev && server) {
          server.ws.send({
            type: "full-reload",
          });
        }
      } catch (error) {
        // Never let a failed regeneration become an unhandled rejection in the dev server
        log.error("Error regenerating image types", error);
      }
    }, debounceMs);
  };

  // Setup file watcher for public directory
  const setupWatcher = () => {
    if (!isDev || watchMode === "vite") return;

    const fullImageDir = getFullImageDir();

    if (!fullImageDir || !fs.existsSync(fullImageDir)) {
      log.warn(`Image directory does not exist. File watcher not started.`);
      return;
    }

    // Create watcher for the image directory
    watcher = chokidar.watch(fullImageDir, {
      ignored: (filePath, stats) => {
        const relativePath = path.posix.relative(fullImageDir, filePath);
        const segments = relativePath.split(path.posix.sep);

        // Ignore excluded directories
        if (segments.some((segment) => excludeDirs.includes(segment))) {
          return true;
        }

        // Only watch image files (chokidar passes stats once it knows them)
        if (stats?.isFile()) {
          return !fileExtensions.some((ext) =>
            filePath.toLowerCase().endsWith(ext),
          );
        }

        return false;
      },
      persistent: true,
      ignoreInitial: true,
    });

    watcher
      .on("add", () => debouncedRegenerate("Image file added (via chokidar)"))
      .on("unlink", () =>
        debouncedRegenerate("Image file removed (via chokidar)"),
      )
      .on("change", () =>
        debouncedRegenerate("Image file changed (via chokidar)"),
      )
      .on("error", () => log.error("File watcher error"));

    log.info(`⏱️  Watching for image changes`);
  };

  // Cleanup watcher
  const cleanupWatcher = () => {
    if (watcher) {
      watcher.close();
      watcher = null;
    }
    if (regenerateTimeout) {
      clearTimeout(regenerateTimeout);
      regenerateTimeout = null;
    }
  };

  // Generate the TypeScript definitions. Resolves true when the output file was written.
  const generateTypes = async (): Promise<boolean> => {
    const fullImageDir = getFullImageDir();
    const fullOutputFile = path.posix.join(root, outputFile);

    if (!fullImageDir) {
      log.warn(
        `Vite has no public directory (publicDir: false). Skipping type generation.`,
      );
      return false;
    }

    // Ensure the image directory exists
    if (!fs.existsSync(fullImageDir)) {
      log.warn(`Image directory does not exist. Skipping type generation.`);
      return false;
    }

    let generatedCode: string;
    // Sort so the output is the same on every filesystem
    const imageFiles = getImageFiles(fullImageDir).sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
    const imageFileType = `export type ${imageInformationName} = { title: string, path: ${imagePathName} | (string & {}), aspectRatio: string}`;

    if (imageFiles.length === 0) {
      log.warn(`Warning: No image files found in ${fullImageDir}`);

      generatedCode = `export type ${imagePathName} = never\n`;

      if (exportImageInformation) {
        const imageFileRecord = `const ${imageInformationName}s: Record<${imagePathName}, ${imageInformationName}> = {} as const;\n\nexport { ${imageInformationName}s };\n`;
        generatedCode =
          generatedCode + `\n\n${imageFileType}\n\n${imageFileRecord}`;
      }
    } else {
      // Generate the paths
      generatedCode = `export type ${imagePathName} = ${imageFiles
        .map((file) => {
          const filePath = file.path;
          const relativePath = path.posix.join(
            "/",
            path.posix.relative(publicDir, filePath),
          );
          return JSON.stringify(relativePath);
        })
        .join(" | ")}\n`;

      if (exportImageInformation) {
        const imageFileRecord = `const ${imageInformationName}s: Record<${imagePathName}, ${imageInformationName}> = {\n${(
          await Promise.all(
            imageFiles.map(async (file) => {
              const title = JSON.stringify(file.file);
              const filePath = file.path;
              const relativePath = JSON.stringify(
                path.posix.join("/", path.posix.relative(publicDir, filePath)),
              );
              let aspectRatio = "1 / 1";
              try {
                const dimensions = await imageSizeFromFile(filePath);
                aspectRatio = `${dimensions.width} / ${dimensions.height}`;
              } catch (error) {
                log.warn(
                  `Could not get dimensions for ${filePath}: ${(error as Error).message}`,
                );
              }
              return `${relativePath}: {\ntitle: ${title},\npath: ${relativePath},\naspectRatio: ${JSON.stringify(aspectRatio)}\n}`;
            }),
          )
        ).join(",\n")}\n};\n\nexport { ${imageInformationName}s };\n`;

        generatedCode =
          generatedCode + `\n\n${imageFileType}\n\n${imageFileRecord}`;
      }
    }

    try {
      // Ensure output directory exists
      fs.mkdirSync(path.posix.dirname(fullOutputFile), { recursive: true });

      let formattedCode = generatedCode;

      if (prettierFormat) {
        const prettier = requireFromProject<typeof PrettierModule>(
          root,
          "prettier",
        );
        const prettierConfig = await prettier.resolveConfig(fullOutputFile);
        formattedCode = await prettier.format(formattedCode, {
          parser: "typescript",
          ...prettierConfig,
        });
      }

      if (eslintFormat) {
        const { ESLint } = requireFromProject<typeof ESLintModule>(
          root,
          "eslint",
        );
        const eslintConfig = new ESLint({ cwd: root, fix: true });
        const results = await eslintConfig.lintText(formattedCode, {
          filePath: fullOutputFile,
        });

        formattedCode = results[0].output ?? formattedCode;
      }

      // Skip the write when nothing changed, so watchers and editors are not woken up
      const existingCode = fs.existsSync(fullOutputFile)
        ? fs.readFileSync(fullOutputFile, "utf8")
        : null;
      if (existingCode === formattedCode) {
        log.info(`Types unchanged`);
        return false;
      }

      fs.writeFileSync(fullOutputFile, formattedCode);

      log.success(`Types generated`);
      return true;
    } catch (error) {
      log.error("Error generating image types", error);
      return false;
    }
  };

  return {
    name: PLUGIN_NAME,
    configResolved(config: ResolvedConfig) {
      root = normalizePath(config.root);
      publicDir = config.publicDir ? normalizePath(config.publicDir) : "";
      isDev = config.command === "serve";
      logger = config.logger;
    },
    async buildStart() {
      // Generate types on build start
      await generateTypes();

      // Setup file watcher after initial generation
      if (isDev && (watchMode === "chokidar" || watchMode === "hybrid")) {
        setupWatcher();
      }
    },
    // Vite calls `watchChange` for created, changed and deleted files;
    // `handleHotUpdate` only runs for changes, so it misses deleted images
    async watchChange(id: string, { event }: { event: WatchChangeEvent }) {
      // Only use Vite's watcher in 'vite' or 'hybrid' mode
      if (!isDev || watchMode === "chokidar") return;

      const normalizedFile = normalizePath(id);
      const fullImageDir = getFullImageDir();

      // Check if the file is inside our image directory (not a sibling with a longer name)
      if (fullImageDir && normalizedFile.startsWith(`${fullImageDir}/`)) {
        const isImageFile = fileExtensions.some((ext) =>
          normalizedFile.toLowerCase().endsWith(ext),
        );

        if (isImageFile) {
          await debouncedRegenerate(
            `Image file ${WATCH_EVENT_VERBS[event]} (via Vite)`,
          );
        }
      }
    },
    configureServer(viteServer: ViteDevServer) {
      server = viteServer;
    },
    buildEnd() {
      cleanupWatcher();
    },
    closeBundle() {
      cleanupWatcher();
    },
  };
}

export { imageTypes as default, imageTypes };
