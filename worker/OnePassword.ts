import { execFile } from "node:child_process";
import type { SecretsLayer } from "alchemy/Secrets";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

// Alchemy `secrets` entry that reads 1Password with the `op` CLI, so deploys
// need no .env file or saved Alchemy profile. Values stay in memory.
//  - `item`: every field labelled like an env var (FOO_BAR) becomes Config.
//  - `refs`: extra variables taken from `op://` references in other items.

const ACCOUNT = "my.1password.com";
const VAULT = "Personal Infra";
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

const op = (args: string[]) =>
  Effect.callback<string>((resume) => {
    execFile(
      "op",
      [...args, "--account", ACCOUNT],
      { maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) =>
        resume(
          error
            ? Effect.die(new Error(`1Password (op ${args.slice(0, 2).join(" ")}): ${stderr.trim() || error.message}`))
            : Effect.succeed(stdout),
        ),
    );
  });

class OnePasswordProvider extends Data.TaggedClass("caloric/SecretProvider::OnePassword")<{
  readonly layer: SecretsLayer;
}> {}

export const OnePassword = (options: { item: string; refs?: Record<string, string> }) =>
  new OnePasswordProvider({
    layer: ConfigProvider.layerAdd(
      Effect.gen(function* () {
        const [item, refs] = yield* Effect.all(
          [
            op(["item", "get", options.item, "--vault", VAULT, "--format", "json"]),
            Effect.forEach(
              Object.entries(options.refs ?? {}),
              ([name, ref]) => Effect.map(op(["read", "--no-newline", ref]), (value) => [name, value] as const),
              { concurrency: "unbounded" },
            ),
          ],
          { concurrency: "unbounded" },
        );
        const { fields = [] } = JSON.parse(item) as { fields?: { label?: string; value?: string }[] };
        const env: Record<string, string> = {};
        for (const { label, value } of fields) {
          if (label && ENV_NAME.test(label) && value !== undefined) env[label] = value;
        }
        for (const [name, value] of refs) env[name] = value;
        yield* Effect.logDebug(`Loaded ${Object.keys(env).length} secrets from 1Password`);
        return ConfigProvider.fromEnv({ env, preserveEmptyStrings: true });
      }),
      { asPrimary: true },
    ),
  });
