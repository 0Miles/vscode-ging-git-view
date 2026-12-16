/* electron-builder's configuration for the update E2E's two builds (#712,
 * .github/workflows/desktop-update-e2e.yml): electron-builder.yml as it is,
 * but published to a generic server on this machine, at the version the
 * build is for and into a folder of its own. The old build reads its updates
 * from that server (the app-update.yml electron-builder writes into it), and
 * the new build's folder is what the server serves (e2e/updateFeed.ts).
 *
 *   GING_UPDATE_FEED=http://127.0.0.1:<port>/ GING_UPDATE_VERSION=0.0.1 \
 *   GING_UPDATE_OUTPUT=dist-update/0.0.1 \
 *     electron-builder --config smoke/localFeedConfig.js --linux AppImage
 *
 * The product is not given a way to read updates from elsewhere (ADR-0032:
 * no exit for the tests in the product); only these builds are pointed at the
 * local server, when they are built. A whole configuration file rather than
 * `-c.publish.*` on the command line: electron-builder merges those into the
 * configuration's own publish, a GitHub provider's owner and repo among it,
 * which a generic provider refuses. So every publish is taken out here and
 * the one generic provider put in.
 *
 * electron-builder takes `--config` alone: with `-c.*` beside it, the file
 * would become the parent of electron-builder.yml, which would win again. */

const fs = require("node:fs");
const path = require("node:path");

/** electron-builder's own YAML parser, the one it reads electron-builder.yml
 *  with: a dependency of app-builder-lib, itself of electron-builder. */
function parseYaml(text) {
  const dirOf = (name, from) =>
    path.dirname(require.resolve(`${name}/package.json`, { paths: [from] }));
  const builder = dirOf("electron-builder", __dirname);
  const lib = dirOf("app-builder-lib", builder);
  return require(require.resolve("js-yaml", { paths: [lib] })).load(text);
}

/** `config` with every `publish` taken out — its own and each platform's
 *  or target's — and published to the generic server at `url` alone, as
 *  `version`, into `output`. `config` itself is left as it was. */
function localFeedConfig(config, { url, version, output }) {
  if (new URL(url).hostname !== "127.0.0.1") {
    throw new Error(`the update feed is to be on 127.0.0.1, not ${url}`);
  }
  const result = structuredClone(config);
  for (const value of Object.values(result)) {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      delete value.publish;
    }
  }
  result.publish = { provider: "generic", url };
  result.extraMetadata = { ...result.extraMetadata, version };
  result.directories = { ...result.directories, output };
  return result;
}

/** The configuration for the build `env` names. */
function fromEnv(env) {
  const wanted = (name) => {
    const value = env[name];
    if (value === undefined || value === "") throw new Error(`${name} is not set`);
    return value;
  };
  const feed = {
    url: wanted("GING_UPDATE_FEED"),
    version: wanted("GING_UPDATE_VERSION"),
    output: wanted("GING_UPDATE_OUTPUT")
  };
  const file = path.join(__dirname, "..", "electron-builder.yml");
  return localFeedConfig(parseYaml(fs.readFileSync(file, "utf8")), feed);
}

// electron-builder calls the function with a request of its own.
module.exports = () => fromEnv(process.env);
module.exports.localFeedConfig = localFeedConfig;
module.exports.fromEnv = fromEnv;
