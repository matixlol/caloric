import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { OnePassword } from "./OnePassword.ts";
import Api from "./src/Api.worker.ts";
import { isProduction } from "./src/Stage.ts";

export default Alchemy.Stack(
  "Caloric",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
    // Config and Cloudflare credentials come from 1Password, then the shell, which overrides it.
    // Declaring `secrets` also stops Alchemy reading .env files.
    secrets: ({ stage }) =>
      OnePassword({
        item: `Caloric ${stage} deploy secrets`,
        refs: {
          CLOUDFLARE_API_TOKEN: "op://Personal/cloudflare caloric token/password",
          CLOUDFLARE_ACCOUNT_ID: "op://Personal/cloudflare caloric token/account id",
        },
      }),
  },
  Effect.gen(function* () {
    // Without the production secret every iOS user's session cookie stops working.
    const authSecret = yield* Config.Redacted("BETTER_AUTH_SECRET").pipe(Config.option);
    if (isProduction && Option.isNone(authSecret)) {
      return yield* Effect.die(new Error("BETTER_AUTH_SECRET must be set for prod (1Password: Caloric prod deploy secrets)."));
    }
    const api = yield* Api;
    return { url: api.url };
  }),
);
