const fs = require("node:fs");
const path = require("node:path");

const dist = path.resolve(__dirname, "../dist");
const target = path.resolve(process.argv[2] || "YanyuanRouteLab.html");
const read = file => fs.readFileSync(path.join(dist, file), "utf8").replace(/\r\n/g, "\n");
const html = read("index.html");
const scriptFiles = [];
const inlined = html
  .replace('<link rel="stylesheet" href="style.css">', () => `<style>\n${read("style.css")}\n</style>`)
  .replace(/\s*<script defer src="([\w.-]+)"><\/script>/g, (_, file) => {
    scriptFiles.push(file);
    return "";
  })
  .replace("</body>", () => `${scriptFiles.map(file => `<script>\n${read(file).replace(/<\/script/gi, "<\\/script")}\n</script>`).join("\n")}\n</body>`);

if (scriptFiles.join("|") !== "data.js|routing.js|atlas.js|street.js|app.js") {
  throw new Error("Unexpected runtime scripts in index.html");
}
fs.writeFileSync(target, inlined, "utf8");
console.log(`${target} · ${Buffer.byteLength(inlined)} bytes`);
