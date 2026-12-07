package localservice

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// localCatalogModelDescriptor is the internal catalog search/resolution model
// representation used by localservice after retiring LocalCatalogModelDescriptor
// from the public protobuf wire contract.
type localCatalogModelDescriptor struct {
	ItemId            string
	Source            string
	Title             string
	Description       string
	ModelId           string
	Repo              string
	Revision          string
	TemplateId        string
	Capabilities      []string
	Engine            string
	EngineRuntimeMode runtimev1.LocalEngineRuntimeMode
	InstallKind       string
	InstallAvailable  bool
	Endpoint          string
	ProviderHints     *runtimev1.LocalProviderHints
	Entry             string
	Files             []string
	License           string
	Hashes            map[string]string
	Tags              []string
	Downloads         int64
	Likes             int64
	LastModified      string
	Verified          bool
	EngineConfig      *structpb.Struct
	HostRequirements  *runtimev1.LocalHostRequirements
	TotalSizeBytes    int64
	SourceProvenance  string
	ModelType         string
}

func (x *localCatalogModelDescriptor) GetItemId() string {
	if x == nil {
		return ""
	}
	return x.ItemId
}

func (x *localCatalogModelDescriptor) GetSource() string {
	if x == nil {
		return ""
	}
	return x.Source
}

func (x *localCatalogModelDescriptor) GetTitle() string {
	if x == nil {
		return ""
	}
	return x.Title
}

func (x *localCatalogModelDescriptor) GetDescription() string {
	if x == nil {
		return ""
	}
	return x.Description
}

func (x *localCatalogModelDescriptor) GetModelId() string {
	if x == nil {
		return ""
	}
	return x.ModelId
}

func (x *localCatalogModelDescriptor) GetRepo() string {
	if x == nil {
		return ""
	}
	return x.Repo
}

func (x *localCatalogModelDescriptor) GetRevision() string {
	if x == nil {
		return ""
	}
	return x.Revision
}

func (x *localCatalogModelDescriptor) GetTemplateId() string {
	if x == nil {
		return ""
	}
	return x.TemplateId
}

func (x *localCatalogModelDescriptor) GetCapabilities() []string {
	if x == nil {
		return nil
	}
	return x.Capabilities
}

func (x *localCatalogModelDescriptor) GetEngine() string {
	if x == nil {
		return ""
	}
	return x.Engine
}

func (x *localCatalogModelDescriptor) GetEngineRuntimeMode() runtimev1.LocalEngineRuntimeMode {
	if x == nil {
		return runtimev1.LocalEngineRuntimeMode_LOCAL_ENGINE_RUNTIME_MODE_UNSPECIFIED
	}
	return x.EngineRuntimeMode
}

func (x *localCatalogModelDescriptor) GetInstallKind() string {
	if x == nil {
		return ""
	}
	return x.InstallKind
}

func (x *localCatalogModelDescriptor) GetInstallAvailable() bool {
	if x == nil {
		return false
	}
	return x.InstallAvailable
}

func (x *localCatalogModelDescriptor) GetEndpoint() string {
	if x == nil {
		return ""
	}
	return x.Endpoint
}

func (x *localCatalogModelDescriptor) GetProviderHints() *runtimev1.LocalProviderHints {
	if x == nil {
		return nil
	}
	return x.ProviderHints
}

func (x *localCatalogModelDescriptor) GetEntry() string {
	if x == nil {
		return ""
	}
	return x.Entry
}

func (x *localCatalogModelDescriptor) GetFiles() []string {
	if x == nil {
		return nil
	}
	return x.Files
}

func (x *localCatalogModelDescriptor) GetLicense() string {
	if x == nil {
		return ""
	}
	return x.License
}

func (x *localCatalogModelDescriptor) GetHashes() map[string]string {
	if x == nil {
		return nil
	}
	return x.Hashes
}

func (x *localCatalogModelDescriptor) GetTags() []string {
	if x == nil {
		return nil
	}
	return x.Tags
}

func (x *localCatalogModelDescriptor) GetDownloads() int64 {
	if x == nil {
		return 0
	}
	return x.Downloads
}

func (x *localCatalogModelDescriptor) GetLikes() int64 {
	if x == nil {
		return 0
	}
	return x.Likes
}

func (x *localCatalogModelDescriptor) GetLastModified() string {
	if x == nil {
		return ""
	}
	return x.LastModified
}

func (x *localCatalogModelDescriptor) GetVerified() bool {
	if x == nil {
		return false
	}
	return x.Verified
}

func (x *localCatalogModelDescriptor) GetEngineConfig() *structpb.Struct {
	if x == nil {
		return nil
	}
	return x.EngineConfig
}

func (x *localCatalogModelDescriptor) GetHostRequirements() *runtimev1.LocalHostRequirements {
	if x == nil {
		return nil
	}
	return x.HostRequirements
}

func (x *localCatalogModelDescriptor) GetTotalSizeBytes() int64 {
	if x == nil {
		return 0
	}
	return x.TotalSizeBytes
}

func (x *localCatalogModelDescriptor) GetSourceProvenance() string {
	if x == nil {
		return ""
	}
	return x.SourceProvenance
}

func (x *localCatalogModelDescriptor) GetModelType() string {
	if x == nil {
		return ""
	}
	return x.ModelType
}

func (x *localCatalogModelDescriptor) Clone() *localCatalogModelDescriptor {
	if x == nil {
		return nil
	}
	out := &localCatalogModelDescriptor{
		ItemId:            x.ItemId,
		Source:            x.Source,
		Title:             x.Title,
		Description:       x.Description,
		ModelId:           x.ModelId,
		Repo:              x.Repo,
		Revision:          x.Revision,
		TemplateId:        x.TemplateId,
		Capabilities:      append([]string(nil), x.Capabilities...),
		Engine:            x.Engine,
		EngineRuntimeMode: x.EngineRuntimeMode,
		InstallKind:       x.InstallKind,
		InstallAvailable:  x.InstallAvailable,
		Endpoint:          x.Endpoint,
		ProviderHints:     cloneProviderHints(x.ProviderHints),
		Entry:             x.Entry,
		Files:             append([]string(nil), x.Files...),
		License:           x.License,
		Tags:              append([]string(nil), x.Tags...),
		Downloads:         x.Downloads,
		Likes:             x.Likes,
		LastModified:      x.LastModified,
		Verified:          x.Verified,
		HostRequirements:  cloneHostRequirements(x.HostRequirements),
		TotalSizeBytes:    x.TotalSizeBytes,
		SourceProvenance:  x.SourceProvenance,
		ModelType:         x.ModelType,
	}
	if x.Hashes != nil {
		out.Hashes = cloneStringMap(x.Hashes)
	}
	if x.EngineConfig != nil {
		out.EngineConfig, _ = proto.Clone(x.EngineConfig).(*structpb.Struct)
	}
	return out
}
