/**
 * Model providers from Pi extensions: the `providerExtensions` in settings.json are paths to Pi extension modules
 * (such as slicc-adobe's index.ts). Each runs with an API where `registerProvider` goes to Pi's model runtime, as in
 * Pi itself; the rest of Pi's extension API does nothing here, and says so once. Sign-ins stay Pi's: a provider's
 * OAuth credentials come from ~/.pi/agent/auth.json (`pi` then `/login <provider>` on this machine).
 */
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

type Activate = (pi: unknown) => unknown;

/** The part of Pi's extension API a provider extension needs; everything else is a no-op. */
function providerOnlyApi(runtime: ModelRuntime, from: string, registered: string[]): unknown {
  const told = new Set<string>();
  const api = {
    registerProvider(id: string, config: Parameters<ModelRuntime["registerProvider"]>[1]) {
      runtime.registerProvider(id, config);
      registered.push(id);
    },
  };
  return new Proxy(api, {
    get(target, key) {
      if (key in target) return target[key as keyof typeof target];
      if (typeof key === "symbol" || key === "then") return undefined;
      return () => {
        if (!told.has(key)) console.warn(`[providers] ${from}: pi.${key} is not supported here; only registerProvider is.`);
        told.add(key);
      };
    },
  });
}

/**
 * Pi gives its extensions its own Pi packages (`@earendil-works/*`, peer dependencies there): when an extension's
 * folder has none, they resolve to this backend's, as in Pi, and pi-ai's root to pi-ai/compat. Registered once.
 */
let piPackagesShared = false;

function sharePiPackages() {
  if (piPackagesShared) return;
  piPackagesShared = true;
  const here = import.meta.url;
  registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if (!specifier.startsWith("@earendil-works/")) throw error;
        // Extensions made for Pi before 1.0 import getModels and the like from pi-ai's root: Pi 1.x keeps those in compat.
        const shared = specifier === "@earendil-works/pi-ai" ? "@earendil-works/pi-ai/compat" : specifier;
        return next(shared, { ...context, parentURL: here });
      }
    },
  });
}

const expand = (path: string) => (path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(path));

/** Runs each extension, and returns the providers they registered. One that fails is logged and skipped. */
export async function loadProviderExtensions(runtime: ModelRuntime, paths: readonly string[]): Promise<string[]> {
  const registered: string[] = [];
  if (paths.length > 0) sharePiPackages();
  for (const path of paths) {
    const file = expand(path);
    try {
      const module = (await import(pathToFileURL(file).href)) as { default?: Activate };
      if (typeof module.default !== "function") throw new Error("it has no default export to run");
      await module.default(providerOnlyApi(runtime, file, registered));
    } catch (error) {
      console.error(`[providers] ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return registered;
}
