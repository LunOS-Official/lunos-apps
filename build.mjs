import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, "dist");
await mkdir(out, { recursive: true });
const wasmSources = [
  { package: "gearhash-jit", file: "wasm.js", name: "gearhash.wasm", constructor: "new WebAssembly.Module(bytes)", remove: ["const bytes = generateWasmBytes();"] },
  { package: "@huggingface/blake3-jit", file: "wasm-simd.js", name: "blake3.wasm", constructor: "new WebAssembly.Module(wasmBytes.buffer)", remove: ["const wasmBytes = cachedWasmBytes || generateWasmBytes();", "cachedWasmBytes = wasmBytes;"] }
];
const replacements = new Map();
for (const item of wasmSources) {
  const path = join(dirname(fileURLToPath(import.meta.resolve(item.package))), item.file);
  const source = await readFile(path, "utf8");
  if (!source.includes(item.constructor)) throw Error(`Unsupported ${item.package} runtime; review the pinned SDK before building.`);
  const generator = await build({
    stdin: { contents: source + "\nexport { generateWasmBytes };", resolveDir: dirname(path) },
    bundle: true, platform: "node", format: "esm", write: false
  });
  const module = await import("data:text/javascript;base64," + Buffer.from(generator.outputFiles[0].text).toString("base64"));
  await writeFile(join(out, item.name), module.generateWasmBytes());
  let workerSource = `import compiledWasm from "./${item.name}";\n` + source.replace(item.constructor, "compiledWasm");
  for (const statement of item.remove) workerSource = workerSource.replace(statement, "");
  replacements.set(resolve(path), workerSource);
}
await build({
  absWorkingDir: root,
  entryPoints: ["worker.js"], outfile: "dist/worker.js", bundle: true,
  platform: "browser", target: "es2022", format: "esm", minify: true,
  legalComments: "external",
  plugins: [{
    name: "cloudflare-static-wasm",
    setup(builder) {
      builder.onResolve({ filter: /^@huggingface\/hub$/ }, () => ({ path: join(root, "node_modules/@huggingface/hub/dist/browser/index.mjs") }));
      builder.onLoad({ filter: /(?:wasm|wasm-simd)\.js$/ }, async args => {
        const contents = replacements.get(resolve(args.path));
        return contents ? { contents, loader: "js", resolveDir: dirname(args.path) } : undefined;
      });
      builder.onResolve({ filter: /(?:gearhash|blake3)\.wasm$/ }, args => ({ path: "./" + args.path.split("/").pop(), external: true }));
    }
  }]
});
const licenses = [];
for (const name of ["@huggingface/hub", "@huggingface/xetchunk-wasm", "gearhash-jit", "@huggingface/blake3-jit"]) {
  const directory = join(root, "node_modules", name);
  let license;
  try { license = await readFile(join(directory, "LICENSE"), "utf8"); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    const metadata = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    license = `Version ${metadata.version}; declared license: ${metadata.license}. The published package does not include a separate LICENSE file. See https://www.npmjs.com/package/${name}.`;
  }
  licenses.push(name + "\n" + license);
}
await writeFile(join(out, "THIRD-PARTY-NOTICES.txt"), licenses.join("\n\n"));
console.log("Built dist/worker.js with static Xet WASM modules for Cloudflare Workers.");
