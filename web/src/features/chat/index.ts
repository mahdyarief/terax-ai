export {
  compatModelIdForEndpoint,
  DEFAULT_MODEL_ID,
  getAutocompleteEligibleModels,
  getCompatModelInfo,
  getPickerModels,
  getProvider,
  isCompatModelId,
  KEYRING_SERVICE,
  MODELS,
  type ModelInfo,
  PROVIDERS,
  type ProviderId,
  type ProviderInfo,
  providerNeedsKey,
  providerSupportsKey,
  STT_PROVIDER_LABELS,
  WHISPERCPP_DEFAULT_BASE_URL,
} from "./config";
export { BUILTIN_AGENTS, newAgentId } from "./lib/agents";
export { isValidHandle, newSnippetId, normalizeHandle } from "./lib/snippets";
export { Chip } from "./Chip";
export { ChipsRow, type FileAttachment as ChatFileAttachment } from "./ChipsRow";
export { SnippetPicker, SnippetPickerContent } from "./SnippetPicker";
export { FilePicker, FilePickerContent } from "./FilePicker";
export { AgentSwitcher } from "./AgentSwitcher";
export { AiStatusBarControls, AiOpenButton } from "./AiStatusBarControls";
export { AiComposerInput } from "./AiComposerInput";

export const loadChatSurface = () => import("./ChatSurface");
export const loadChatIntegrations = () => import("./nativeIntegrations");
export { AiMiniWindow } from "./AiMiniWindow";
export { SelectionAskAi } from "./SelectionAskAi";
export { useSelectionAskAi } from "./useSelectionAskAi";
export { useMiniWindowGeometry } from "./lib/useMiniWindowGeometry";
export * from "./keyring";
