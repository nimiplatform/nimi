package grpcserver

import (
	"context"
	"errors"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	appservice "github.com/nimiplatform/nimi/runtime/internal/services/app"
	"github.com/nimiplatform/nimi/runtime/internal/services/appactivity"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeagent"
	"slices"
)

// Resolve from the current registered declaration and release. App ids and
// display labels are never used as executable selectors.
func displayReceivers(kernel *localappkernel.Kernel) runtimeagent.DisplayInventory {
	return func(ctx context.Context, accountID, subject string) ([]runtimeagent.DisplayReceiver, error) {
		store, packages := kernel.Registrations(), kernel.PackageLifecycle()
		var regs []localappkernel.Registration
		if subject != "" {
			r, err := store.GetBySubject(ctx, subject)
			if errors.Is(err, localappkernel.ErrNotFound) || errors.Is(err, localappkernel.ErrRegistrationUnavailable) {
				return nil, nil
			}
			if err != nil {
				return nil, err
			}
			regs = append(regs, r)
		} else {
			dev, err := store.ListDevelopment(ctx)
			if err != nil {
				return nil, err
			}
			regs = append(regs, dev...)
			releases, err := packages.ListCommittedReleases(ctx)
			if err != nil {
				return nil, err
			}
			for _, release := range releases {
				r, err := store.GetByHandle(ctx, release.RegistrationHandle)
				if errors.Is(err, localappkernel.ErrNotFound) || errors.Is(err, localappkernel.ErrRegistrationUnavailable) {
					continue
				}
				if err != nil {
					return nil, err
				}
				regs = append(regs, r)
			}
		}
		var out []runtimeagent.DisplayReceiver
		for _, r := range regs {
			if !slices.Contains(r.ActivatedDomains, "agent.embodiment") {
				continue
			}
			state, err := store.Status(ctx, r.RegistrationHandle)
			if err != nil || !state.Available || state.State != localappkernel.RegistrationStateActive {
				continue
			}
			var formats []string
			var name string
			switch r.SourceClass {
			case localappkernel.SourceClassLocalDevelopment:
				release, err := appservice.ReadDevelopmentDisplayRelease(r.ProjectRoot, r.ManifestPath)
				if err != nil || release.SourceRef != r.SourceRef || release.AppID != r.AppID ||
					!slices.Equal(release.Declaration, r.RawDeclaration) {
					continue
				}
				formats, name = release.EmbodimentFormats, release.DisplayName
			case localappkernel.SourceClassVerified, localappkernel.SourceClassUserImported:
				release, err := packages.GetCommittedRelease(ctx, r.AppID, r.SourceClass)
				if err != nil || release.RegistrationHandle != r.RegistrationHandle {
					continue
				}
				raw, err := packages.ReadAppInfo(ctx, r.RegistrationHandle, release.ReleaseRef)
				if err != nil {
					continue
				}
				info, err := nimiapppackage.ParseAppInfo(raw)
				if err != nil || info.AppID != r.AppID || !slices.Equal(info.AppAccess, r.RawDeclaration) {
					continue
				}
				formats, name = info.EmbodimentFormats, info.DisplayName
			default:
				continue
			}
			if len(formats) == 0 {
				continue
			}
			out = append(out, runtimeagent.DisplayReceiver{Subject: r.RegisteredAppSubject, SourceGeneration: r.SourceGeneration, DeclarationGeneration: r.DeclarationGeneration,
				View: &runtimev1.LocalAppDisplayReceiver{ReceiverRef: appactivity.AppSourceRef(accountID, r.RegisteredAppSubject), AppId: r.AppID, DisplayName: name, Source: string(r.SourceClass), Formats: formats, Interactive: slices.Contains(r.ActivatedDomains, "agent.local")}})
		}
		return out, ctx.Err()
	}
}
