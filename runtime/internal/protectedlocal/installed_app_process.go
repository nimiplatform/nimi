package protectedlocal

const HomeHarnessExecutionProfile = "nimi-home-harness-v1"

// InstalledAppProcessPolicy comes only from Runtime's committed package
// verification and the current protected Desktop connection.
type InstalledAppProcessPolicy struct {
	RegistrationHandle    string
	TrustClass            LocalAppTrustClass
	SourceGeneration      uint64
	DeclarationGeneration uint64
	HostExecutablePath    string
	HostExecutableDigest  Identifier
	ExecutionProfileRef   string
	SupervisorProcess     ProcessTuple
}

func (policy InstalledAppProcessPolicy) valid() bool {
	return policy.RegistrationHandle != "" && policy.TrustClass.installed() && policy.SourceGeneration != 0 && policy.DeclarationGeneration != 0 &&
		policy.HostExecutablePath != "" && policy.HostExecutableDigest != (Identifier{}) &&
		policy.SupervisorProcess.validate() == nil &&
		((policy.ExecutionProfileRef == "windows-user-mode-as-invoker-v1" && policy.SupervisorProcess.OS == OSWindows) ||
			(policy.ExecutionProfileRef == "macos-user-mode-same-session-v1" && policy.SupervisorProcess.OS == OSMacOS) ||
			(policy.ExecutionProfileRef == ManagedWebExecutionProfileRef && (policy.SupervisorProcess.OS == OSWindows || policy.SupervisorProcess.OS == OSMacOS)) ||
			(policy.ExecutionProfileRef == HomeHarnessExecutionProfile && policy.TrustClass == LocalAppTrustBuiltIn && (policy.SupervisorProcess.OS == OSWindows || policy.SupervisorProcess.OS == OSMacOS)))
}
