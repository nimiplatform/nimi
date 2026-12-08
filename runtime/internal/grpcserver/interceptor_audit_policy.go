package grpcserver

// @nimi-authority: rule.nimi.runtime.rpc-foundations.r001
// @nimi-authority: rule.nimi.runtime.rpc-foundations.r003
// Read-audit policy:
//   - Failures (!success) ALWAYS write a durable SQLite audit row.
//   - Explicit sensitiveAuditReads ALWAYS write a durable SQLite audit row, even
//     on success (overrides ordinaryAudit*Reads as defense-in-depth).
//   - Classified ordinary display/catalog/status/subscription/liveness reads skip
//     durable SQLite audit rows on success while retaining in-memory RecordUsage.
//   - Every mutation, execution, auth/session action, and unknown/unclassified
//     method fails CLOSED to durable audit (true). Never infer read-only from
//     !isWriteMethod(m).

// sensitiveAuditReads lists read-only RPCs that access audit trails, diagnostics,
// billing/usage/cloud history, security/credential/token/session/service state,
// or private content/artifact bytes/storage/memory/AI config. These MUST write a
// durable SQLite audit row even when they succeed.
var sensitiveAuditReads = map[string]struct{}{
	// Audit / Export / Diagnostics
	"/nimi.runtime.v1.RuntimeAuditService/ListAuditEvents":                         {},
	"/nimi.runtime.v1.RuntimeAuditService/ListDesktopAuditEvents":                  {},
	"/nimi.runtime.v1.RuntimeAuditService/ExportAuditEvents":                       {},
	"/nimi.runtime.v1.RuntimeLocalService/ListLocalAudits":                         {},
	"/nimi.runtime.v1.RuntimeAgentService/ListDelegatedApprovalRequests":           {},
	"/nimi.runtime.v1.RuntimeAgentService/ListDelegatedDiagnostics":                {},
	"/nimi.runtime.v1.RuntimeAgentService/GetDelegatedReplayTrace":                 {},
	"/nimi.runtime.v1.RuntimeAgentService/GetDelegatedControlSurfaceSnapshot":      {},
	"/nimi.runtime.v1.RuntimeAgentService/ListDelegatedProviderProfiles":           {},

	// Billing / Usage / Cloud History
	"/nimi.runtime.v1.RuntimeAuditService/ListUsageStats":                          {},
	"/nimi.runtime.v1.RuntimeAuditService/GetDesktopAIUsageSummary":                {},
	"/nimi.runtime.v1.RuntimeAuditService/ListDesktopAICloudHistory":               {},

	// Security / Credentials / Tokens / Session / Access / Service State
	"/nimi.runtime.v1.RuntimeConnectorService/GetConnector":                        {},
	"/nimi.runtime.v1.RuntimeConnectorService/ListConnectors":                      {},
	"/nimi.runtime.v1.RuntimeConnectorService/ListConnectorModels":                 {},
	"/nimi.runtime.v1.RuntimeAccountService/GetAccountSessionStatus":               {},
	"/nimi.runtime.v1.RuntimeAccountService/GetPrimaryRuntimeState":                {},
	"/nimi.runtime.v1.RuntimeExternalAgentService/GetExternalAgentGatewayStatus":   {},
	"/nimi.runtime.v1.RuntimeExternalAgentService/ListExternalAgentTokens":         {},
	"/nimi.runtime.v1.RuntimeExternalExecutorService/ListExternalExecutors":        {},
	"/nimi.runtime.v1.RuntimeExternalExecutorService/ListExternalTargets":          {},
	"/nimi.runtime.v1.RuntimeRemoteAccessService/GetRemoteAccessState":             {},
	"/nimi.runtime.v1.RuntimeRemoteAccessService/GetRemoteAppTunnelStatus":         {},
	"/nimi.runtime.v1.RuntimeRemoteAccessService/SubscribeRemoteAppWakeRequests":   {},
	"/nimi.runtime.v1.RuntimeServiceControlService/GetRuntimeServiceState":         {},
	"/nimi.runtime.v1.RuntimeDevelopmentService/GetDeveloperModeStatus":            {},
	"/nimi.runtime.v1.RuntimeDevelopmentService/GetLocalDevelopmentRunAccess":      {},
	"/nimi.runtime.v1.RuntimeAppService/GetInstalledAppRunAccess":                  {},
	"/nimi.runtime.v1.RuntimeLocalService/GetProductControlRecord":                 {},
	"/nimi.runtime.v1.RuntimeLocalService/GetProductControlCheckSync":              {},
	"/nimi.runtime.v1.RuntimeLocalService/GetProductControlSelectedDataRoot":       {},

	// Private Content / Artifact Bytes / Storage / Memory / AI Config / Tool-Args / Private Messages
	"/nimi.runtime.v1.RuntimeArtifactService/ReadArtifactBytes":                     {},
	"/nimi.runtime.v1.RuntimeAiService/GetScenarioArtifacts":                        {},
	"/nimi.runtime.v1.RuntimeAiService/GetScenarioJob":                              {},
	"/nimi.runtime.v1.RuntimeAiService/GetLocalAppScenarioJob":                      {},
	"/nimi.runtime.v1.RuntimeAiService/SubscribeScenarioJobEvents":                  {},
	"/nimi.runtime.v1.RuntimeAiService/SubscribeLocalAppScenarioJobEvents":          {},
	"/nimi.runtime.v1.RuntimeAiService/ReadLocalAppArtifact":                        {},
	"/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig":                              {},
	"/nimi.runtime.v1.RuntimeAgentService/GetAgentPresentationAsset":                {},
	"/nimi.runtime.v1.RuntimeAgentService/ReadConversationArtifact":                 {},
	"/nimi.runtime.v1.RuntimeAgentService/ReadLocalAppConversationArtifact":         {},
	"/nimi.runtime.v1.RuntimeAgentService/ReadLocalAppConversationMessage":          {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppConversationSnapshot":          {},
	"/nimi.runtime.v1.RuntimeAgentService/GetPublicChatSessionSnapshot":             {},
	"/nimi.runtime.v1.RuntimeAgentService/ListAgentConversationSummaries":           {},
	"/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppConversationEvents":      {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentWork":                     {},
	"/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentWorkToolCalls":           {},
	"/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppAgentWorkEvents":         {},
	"/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppAgentRealtimeEvents":     {},
	"/nimi.runtime.v1.RuntimeAgentService/InspectLocalAppAgentMemory":               {},
	"/nimi.runtime.v1.RuntimeAgentService/GetSharedLocalAgentAIConfig":              {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppSharedLocalAgentAIConfig":      {},
	"/nimi.runtime.v1.AgentSessionService/GetSession":                               {},
	"/nimi.runtime.v1.AgentSessionService/SubscribeBrainSessionEvents":              {},
	"/nimi.runtime.v1.AgentSessionService/SubscribeBodyOutbox":                      {},
	"/nimi.runtime.v1.RuntimeAppService/GetAppStorage":                              {},
	"/nimi.runtime.v1.RuntimeAppService/ReadLocalAppStorageJson":                    {},
	"/nimi.runtime.v1.RuntimeAppService/ReadLocalAppAsset":                          {},
	"/nimi.runtime.v1.RuntimeAppService/RevealLocalAppAsset":                        {},
	"/nimi.runtime.v1.RuntimeAppService/SubscribeAppMessages":                       {},
	"/nimi.runtime.v1.RuntimeIntegrationService/GetIntegrationCall":                 {},
	"/nimi.runtime.v1.RuntimeRealmRealtimeService/ListRealmChats":                   {},
	"/nimi.runtime.v1.RuntimeRealmRealtimeService/SubscribeRealmRealtimeEvents":     {},
	"/nimi.runtime.v1.RuntimeAiVideoSessionService/ReadVideoSessionResult":          {},
	"/nimi.runtime.v1.RuntimeAiRealtimeService/ReadRealtimeEvents":                  {},
}

// ordinaryAuditUnaryReads lists verified read-only / liveness unary RPCs outside
// sensitiveAuditReads that skip durable SQLite audit rows on success.
// Mutating RPCs (including ResolveAppActivityOpenLaunch and
// ResolveLocalEnvironmentActivationGate) and unknown methods are excluded and
// always fail closed to durable audit.
var ordinaryAuditUnaryReads = map[string]struct{}{
	// Standard gRPC health probes
	"/grpc.health.v1.Health/Check": {},
	"/grpc.health.v1.Health/List":  {},

	// Runtime health and desktop AI activity display snapshots
	"/nimi.runtime.v1.RuntimeAuditService/GetRuntimeHealth":             {},
	"/nimi.runtime.v1.RuntimeAuditService/GetDesktopAIActivitySnapshot": {},

	// Ordinary AI catalog, profile, voice inventory, and scheduling reads
	"/nimi.runtime.v1.RuntimeAiService/ListDesktopConnectorReferences": {},
	"/nimi.runtime.v1.RuntimeAiService/ListAppAIConfigOptions":         {},
	"/nimi.runtime.v1.RuntimeAiService/ListLocalAppVoiceAssets":        {},
	"/nimi.runtime.v1.RuntimeAiService/GetVoiceAsset":                  {},
	"/nimi.runtime.v1.RuntimeAiService/ListVoiceAssets":                {},
	"/nimi.runtime.v1.RuntimeAiService/ListPresetVoices":               {},
	"/nimi.runtime.v1.RuntimeAiService/PeekScheduling":                 {},

	// Ordinary provider/model catalog display reads
	"/nimi.runtime.v1.RuntimeConnectorService/ListProviderCatalog":       {},
	"/nimi.runtime.v1.RuntimeConnectorService/ListModelCatalogProviders": {},
	"/nimi.runtime.v1.RuntimeConnectorService/ListCatalogProviderModels": {},
	"/nimi.runtime.v1.RuntimeConnectorService/GetCatalogModelDetail":     {},

	// Ordinary local machine hardware, catalog, loadout, asset, transfer, and plan reads
	"/nimi.runtime.v1.RuntimeLocalService/CollectDeviceProfile":                {},
	"/nimi.runtime.v1.RuntimeLocalService/ListLoadoutRecipes":                  {},
	"/nimi.runtime.v1.RuntimeLocalService/GetMachineLoadouts":                  {},
	"/nimi.runtime.v1.RuntimeLocalService/GetLoadout":                          {},
	"/nimi.runtime.v1.RuntimeLocalService/ListVerifiedAssets":                  {},
	"/nimi.runtime.v1.RuntimeLocalService/ListModelAssets":                     {},
	"/nimi.runtime.v1.RuntimeLocalService/GetModelAsset":                       {},
	"/nimi.runtime.v1.RuntimeLocalService/SearchCatalogModels":                 {},
	"/nimi.runtime.v1.RuntimeLocalService/GetCatalogModelCard":                 {},
	"/nimi.runtime.v1.RuntimeLocalService/ListCatalogVariants":                 {},
	"/nimi.runtime.v1.RuntimeLocalService/ListFeaturedModelAssets":             {},
	"/nimi.runtime.v1.RuntimeLocalService/ListFactoryProfileRecommendations":   {},
	"/nimi.runtime.v1.RuntimeLocalService/ResolveModelInstallPlan":             {},
	"/nimi.runtime.v1.RuntimeLocalService/ListLocalTransfers":                  {},
	"/nimi.runtime.v1.RuntimeLocalService/ResolveLocalEnvironmentPlan":         {},
	"/nimi.runtime.v1.RuntimeLocalService/ListLocalEnvironmentSelectedSources": {},
	"/nimi.runtime.v1.RuntimeLocalService/ListLocalEnvironmentDependencyJobs":  {},

	// Ordinary agent display, snapshot, catalog, and reference reads
	"/nimi.runtime.v1.RuntimeAgentService/GetAgent":                                 {},
	"/nimi.runtime.v1.RuntimeAgentService/ListAgents":                               {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentIntroduction":             {},
	"/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentReferences":              {},
	"/nimi.runtime.v1.RuntimeAgentService/ListLocalAppCharacterSources":             {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentUtopiaSnapshot":           {},
	"/nimi.runtime.v1.RuntimeAgentService/ResolveDesktopAgentReference":             {},
	"/nimi.runtime.v1.RuntimeAgentService/ResolveLocalAppAvatarHostTarget":          {},
	"/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentWorkReferences":          {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentWorkStatus":               {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentRealtimeStatus":           {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppEmbodimentSnapshot":            {},
	"/nimi.runtime.v1.RuntimeAgentService/GetConversationAnchorSnapshot":            {},
	"/nimi.runtime.v1.RuntimeAgentService/GetAgentState":                            {},
	"/nimi.runtime.v1.RuntimeAgentService/ListSharedLocalAgentAIConfigOptions":      {},
	"/nimi.runtime.v1.RuntimeAgentService/PreviewSharedLocalAgentAIProfile":         {},
	"/nimi.runtime.v1.RuntimeAgentService/ListPortableAIProfiles":                   {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentManagerSnapshot":          {},
	"/nimi.runtime.v1.RuntimeAgentService/ListLocalAppSharedLocalAgentAIConfigOptions": {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentAutonomySnapshot":         {},
	"/nimi.runtime.v1.RuntimeAgentService/GetLocalAppAgentPresentationSnapshot":     {},

	// Ordinary agent session display and liveness heartbeat reads
	"/nimi.runtime.v1.AgentSessionService/ListSessions":         {},
	"/nimi.runtime.v1.AgentSessionService/HeartbeatBodyCarrier": {},
	"/nimi.runtime.v1.AgentSessionService/ListAlarms":           {},

	// Ordinary app, activity, package, development, integration, and realm display reads
	"/nimi.runtime.v1.RuntimeAppService/StatLocalAppAsset":                        {},
	"/nimi.runtime.v1.RuntimeAppService/ListLocalAppAssets":                       {},
	"/nimi.runtime.v1.RuntimeAppActivityService/ListAppActivities":                {},
	"/nimi.runtime.v1.RuntimeAppPackageService/GetAppPackageInfo":                 {},
	"/nimi.runtime.v1.RuntimeAppPackageService/ListApprovedAppCatalogTargets":     {},
	"/nimi.runtime.v1.RuntimeAppPackageService/ListCommittedAppReleases":          {},
	"/nimi.runtime.v1.RuntimeAppPackageService/ListAppPackageJobs":                {},
	"/nimi.runtime.v1.RuntimeAppPackageService/GetAppPackageJob":                  {},
	"/nimi.runtime.v1.RuntimeDevelopmentService/ListLocalDevelopmentRegistrations": {},
	"/nimi.runtime.v1.RuntimeIntegrationService/ListIntegrationCatalog":           {},
	"/nimi.runtime.v1.RuntimeIntegrationService/ListIntegrationConnections":       {},
	"/nimi.runtime.v1.RuntimeIntegrationService/ListIntegrationCalls":             {},
	"/nimi.runtime.v1.RuntimeIntegrationService/GetIntegrationManagement":         {},
	"/nimi.runtime.v1.RuntimeIntegrationService/GetIntegrationConnectionSetup":    {},
}

// ordinaryAuditStreamReads lists verified read-only / subscription streams
// outside sensitiveAuditReads that skip durable SQLite audit rows on success.
var ordinaryAuditStreamReads = map[string]struct{}{
	"/grpc.health.v1.Health/Watch":                                               {},
	"/nimi.runtime.v1.RuntimeAuditService/SubscribeRuntimeHealthEvents":          {},
	"/nimi.runtime.v1.RuntimeAuditService/SubscribeDesktopAIActivity":            {},
	"/nimi.runtime.v1.RuntimeAccountService/SubscribeAccountSessionEvents":       {},
	"/nimi.runtime.v1.RuntimeLocalService/WatchLocalTransfers":                   {},
	"/nimi.runtime.v1.RuntimeAgentService/SubscribeLocalAppEmbodimentEvents":     {},
	"/nimi.runtime.v1.AgentSessionService/WatchSessionOverview":                  {},
	"/nimi.runtime.v1.RuntimeAppActivityService/SubscribeAppActivityChanges":     {},
	"/nimi.runtime.v1.RuntimeAppActivityService/SubscribeAppActivityOpenRequests": {},
	"/nimi.runtime.v1.RuntimeIntegrationService/SubscribeIntegrationSnapshots":   {},
}

func requiresDurableAudit(fullMethod string, success bool, ordinaryReads map[string]struct{}) bool {
	if !success {
		return true
	}
	if _, sensitive := sensitiveAuditReads[fullMethod]; sensitive {
		return true
	}
	_, ordinary := ordinaryReads[fullMethod]
	return !ordinary
}
