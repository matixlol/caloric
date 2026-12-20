import * as OpenRouterClient from "@effect/ai-openrouter/OpenRouterClient";
import * as OpenRouterLanguageModel from "@effect/ai-openrouter/OpenRouterLanguageModel";
import * as LanguageModel from "effect/ai/LanguageModel";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

// The assistant's model is fixed in code; change it here and redeploy.
// GPT-6.3 Astra rejects disabling reasoning, so "minimal" is its fastest setting.
const assistantModel = "openai/gpt-6.3-astra";
const assistantReasoningEffort = "minimal";

// The assistant's LanguageModel. The API key is optional so stages without one
// still boot; turns then fail with OpenRouter's authentication error, as in
// backend/. OpenRouter reports billed cost in every response's `usage.cost`
// (finish part metadata), so no extra request flag is needed.
export const AssistantModelLive: Layer.Layer<
  LanguageModel.LanguageModel,
  Config.ConfigError,
  HttpClient.HttpClient
> = Layer.effect(
  LanguageModel.LanguageModel,
  Effect.gen(function* () {
    const apiKey = yield* Config.Redacted("OPENROUTER_API_KEY").pipe(Config.option);
    const client = yield* OpenRouterClient.make({ apiKey: Option.getOrUndefined(apiKey), siteTitle: "Caloric" });
    return yield* OpenRouterLanguageModel.make({
      model: assistantModel,
      config: { reasoning: { effort: assistantReasoningEffort } },
    }).pipe(Effect.provideService(OpenRouterClient.OpenRouterClient, client));
  }),
);
