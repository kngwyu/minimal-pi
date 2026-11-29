import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const usage = `usage: node scripts/install.mjs [options] [package...]

Installs pi packages from this checkout with \`pi install\`, which writes them to
your personal settings (~/.pi/agent/settings.json) so they load in every project.

Packages are installed by absolute path, so they are loaded in place from this
checkout and later edits take effect after a pi restart or /reload.

Arguments:
  package            Directory or package name, for example pi-minimal-ssh.
                     Defaults to every package in this checkout.

Options:
  -l, --local        Write to .pi/settings.json instead of personal settings
  -n, --dry-run      Print the commands without running them
  -h, --help         Show this help
`;

const pi = process.platform === "win32" ? "pi.cmd" : "pi";

const options = { local: false, dryRun: false };
const selected = [];

for (const arg of process.argv.slice(2)) {
	if (arg === "-h" || arg === "--help") {
		console.log(usage);
		process.exit(0);
	} else if (arg === "-l" || arg === "--local") {
		options.local = true;
	} else if (arg === "-n" || arg === "--dry-run") {
		options.dryRun = true;
	} else if (arg.startsWith("-")) {
		console.error(`Unknown option: ${arg}\n`);
		console.error(usage);
		process.exit(2);
	} else {
		selected.push(arg);
	}
}

const packages = readdirSync(".", { withFileTypes: true })
	.filter((entry) => entry.isDirectory() && entry.name.startsWith("pi-"))
	.map((entry) => {
		const manifest = JSON.parse(readFileSync(`${entry.name}/package.json`, "utf8"));
		return { dir: entry.name, name: manifest.name, path: resolve(entry.name) };
	})
	.sort((a, b) => a.name.localeCompare(b.name));

if (packages.length === 0) {
	console.error("No packages found. Run this script from the repository root.");
	process.exit(1);
}

const chosen = [];

for (const wanted of selected) {
	const match = packages.find((entry) => entry.dir === wanted || entry.name === wanted);

	if (!match) {
		console.error(`Unknown package: ${wanted}`);
		console.error(`Available packages: ${packages.map((entry) => entry.name).join(", ")}`);
		process.exit(2);
	}

	if (!chosen.includes(match)) {
		chosen.push(match);
	}
}

const targets = chosen.length > 0 ? chosen : packages;

for (const target of targets) {
	const args = ["install", target.path];

	if (options.local) {
		args.push("--local");
	}

	console.log(`\n> ${pi} ${args.join(" ")}`);

	if (options.dryRun) {
		continue;
	}

	const result = spawnSync(pi, args, { stdio: "inherit" });

	if (result.error?.code === "ENOENT") {
		console.error(`\nCould not run "${pi}". Make sure pi is installed and on PATH.`);
		process.exit(1);
	}

	if (result.status !== 0) {
		process.exit(result.status ?? 1);
	}
}

const scope = options.local ? "project settings" : "personal settings";

if (options.dryRun) {
	console.log(`\nDry run: would install ${targets.length} package(s) into ${scope}.`);
} else {
	console.log(`\nInstalled ${targets.length} package(s) into ${scope}. Restart pi or run /reload.`);
}
