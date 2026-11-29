import { normalize } from "node:path";

export type PathMapper = (localPath: string) => string;

function stripTrailingSlashes(value: string): string {
	const stripped = value.replace(/\/+$/, "");
	return stripped === "" ? "/" : stripped;
}

export function toPosixPath(value: string): string {
	return value.replace(/\\/g, "/");
}

/**
 * Map a local absolute path into the remote working directory.
 *
 * Paths under `localCwd` become relative to `remoteCwd`; anything else is kept
 * as an absolute remote path. This avoids the sibling-prefix bug of a naive
 * `path.replace(localCwd, remoteCwd)`.
 */
export function createPathMapper(localCwd: string, remoteCwd: string): PathMapper {
	const localRoot = stripTrailingSlashes(toPosixPath(normalize(localCwd)));
	const remoteRoot = stripTrailingSlashes(toPosixPath(remoteCwd));
	const localPrefix = localRoot === "/" ? "/" : `${localRoot}/`;

	return (localPath) => {
		const localPosix = toPosixPath(normalize(localPath));

		if (localPosix === localRoot) {
			return remoteRoot;
		}

		if (localPosix.startsWith(localPrefix)) {
			const remainder = localPosix.slice(localPrefix.length);
			return remoteRoot === "/" ? `/${remainder}` : `${remoteRoot}/${remainder}`;
		}

		return localPosix;
	};
}
