import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const script = process.argv[2];

if (!script) {
	console.error("usage: node scripts/run-workspace-script.mjs <script>");
	process.exit(2);
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const packages = readdirSync(".", { withFileTypes: true })
	.filter((entry) => entry.isDirectory() && entry.name.startsWith("pi-"))
	.map((entry) => entry.name)
	.sort();

let ran = false;

for (const dir of packages) {
	const manifest = JSON.parse(readFileSync(`${dir}/package.json`, "utf8"));

	if (typeof manifest.scripts?.[script] !== "string") {
		continue;
	}

	ran = true;
	console.log(`\n> ${dir}: npm run ${script}`);

	const result = spawnSync(npm, ["run", script], {
		cwd: dir,
		stdio: "inherit",
	});

	if (result.status !== 0) {
		process.exit(result.status ?? 1);
	}
}

if (!ran) {
	console.log(`No package defines "${script}".`);
}
