import type { PluginManifest, PluginMarketplaceFile } from "../../../shared/pluginSdk";

export interface BuiltinMarketplaceSeed {
  manifest: PluginManifest;
  files?: PluginMarketplaceFile[];
}
