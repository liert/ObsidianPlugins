import { copyFile, mkdir } from "node:fs/promises";
import esbuild from "esbuild";

const outdir = "dist/work-ledger";
const watch = process.argv.includes("--watch");
await mkdir(outdir, { recursive: true });
await Promise.all(
  ["manifest.json", "styles.css", "README.md"].map((file) => copyFile(file, `${outdir}/${file}`)),
);

const options = {
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian"],
  format: "cjs",
  target: "es2022",
  jsx: "automatic",
  sourcemap: watch ? "inline" : false,
  minify: !watch,
  define: { "process.env.NODE_ENV": JSON.stringify(watch ? "development" : "production") },
  outfile: `${outdir}/main.js`,
};

if (watch) {
  const context = await esbuild.context(options);
  await context.watch();
} else {
  await esbuild.build(options);
}
