import { baseConfig } from "@ostermann/eslint-config";
import { defineConfig } from "eslint/config";

export default defineConfig(
  {
    extends: [baseConfig],
  },
  // Resolve tsconfig.json from this folder, not the folder ESLint runs from
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  // The plugin's public entry keeps its default export, so existing
  // `import imageTypes from "vite-plugin-image-types"` imports don't break
  {
    files: ["src/index.ts"],
    rules: {
      // import
      "import/no-default-export": "off",
    },
  },
);
