package capabilitydriver

import (
	"fmt"
	"io"
	"strings"
	"sync"
	"time"
)

type ArtifactBodyKind string

const (
	ArtifactBodyBoundedBytes       ArtifactBodyKind = "bounded_bytes"
	ArtifactBodyIncrementalStream  ArtifactBodyKind = "incremental_stream"
	ArtifactBodyCommittedReference ArtifactBodyKind = "committed_custody_reference"
)

// ArtifactBody is the closed Host/Driver body handoff. Exactly one variant is
// present. An accepted incremental stream has one consumer and one Close owner.
type ArtifactBody struct {
	mu        sync.Mutex
	kind      ArtifactBodyKind
	bytes     []byte
	stream    io.ReadCloser
	reference *RuntimeCustodyReference
}

func NewBoundedArtifactBody(payload []byte) (*ArtifactBody, error) {
	if len(payload) == 0 {
		return nil, fmt.Errorf("bounded artifact body is empty")
	}
	return &ArtifactBody{kind: ArtifactBodyBoundedBytes, bytes: append([]byte(nil), payload...)}, nil
}

func NewIncrementalArtifactBody(source io.ReadCloser) (*ArtifactBody, error) {
	if source == nil {
		return nil, fmt.Errorf("incremental artifact body is missing")
	}
	return &ArtifactBody{kind: ArtifactBodyIncrementalStream, stream: source}, nil
}

func NewCommittedArtifactBody(reference *RuntimeCustodyReference) (*ArtifactBody, error) {
	if reference == nil {
		return nil, fmt.Errorf("committed artifact reference is missing")
	}
	return &ArtifactBody{kind: ArtifactBodyCommittedReference, reference: reference}, nil
}

func (body *ArtifactBody) Kind() ArtifactBodyKind {
	if body == nil {
		return ""
	}
	return body.kind
}

func (body *ArtifactBody) BoundedBytes() []byte {
	if body == nil || body.kind != ArtifactBodyBoundedBytes {
		return nil
	}
	return append([]byte(nil), body.bytes...)
}

func (body *ArtifactBody) TakeIncrementalStream() io.ReadCloser {
	if body == nil || body.kind != ArtifactBodyIncrementalStream {
		return nil
	}
	body.mu.Lock()
	defer body.mu.Unlock()
	source := body.stream
	body.stream = nil
	return source
}

func (body *ArtifactBody) CommittedReference() *RuntimeCustodyReference {
	if body == nil || body.kind != ArtifactBodyCommittedReference {
		return nil
	}
	return body.reference
}

func CloseArtifactBodies(values map[string]*ArtifactBody) {
	for _, body := range values {
		if body == nil {
			continue
		}
		if stream := body.TakeIncrementalStream(); stream != nil {
			_ = stream.Close()
		}
	}
}

type RuntimeCustodyDescriptor struct {
	ArtifactID           string
	AccountID            string
	RegisteredAppSubject string
	ProducerAppID        string
	SizeBytes            int64
	ContentSHA256        string
	MIMEType             string
	EligibleOperation    string
	ExpiresAt            time.Time
}

// RuntimeCustodyIssuer is process-private Runtime identity. References issued
// by another issuer cannot validate even when every visible descriptor value
// is copied.
type RuntimeCustodyIssuer struct{ identity *byte }

type RuntimeCustodyReference struct {
	issuer     *RuntimeCustodyIssuer
	descriptor RuntimeCustodyDescriptor
}

func (reference *RuntimeCustodyReference) ArtifactID() string {
	if reference == nil {
		return ""
	}
	return reference.descriptor.ArtifactID
}

func NewRuntimeCustodyIssuer() *RuntimeCustodyIssuer {
	return &RuntimeCustodyIssuer{identity: new(byte)}
}

func (issuer *RuntimeCustodyIssuer) Issue(descriptor RuntimeCustodyDescriptor) (*RuntimeCustodyReference, error) {
	descriptor.ArtifactID = strings.TrimSpace(descriptor.ArtifactID)
	descriptor.AccountID = strings.TrimSpace(descriptor.AccountID)
	descriptor.RegisteredAppSubject = strings.TrimSpace(descriptor.RegisteredAppSubject)
	descriptor.ProducerAppID = strings.TrimSpace(descriptor.ProducerAppID)
	descriptor.ContentSHA256 = strings.ToLower(strings.TrimSpace(descriptor.ContentSHA256))
	descriptor.MIMEType = strings.ToLower(strings.TrimSpace(descriptor.MIMEType))
	descriptor.EligibleOperation = strings.TrimSpace(descriptor.EligibleOperation)
	if issuer == nil || issuer.identity == nil || descriptor.ArtifactID == "" || descriptor.AccountID == "" ||
		descriptor.RegisteredAppSubject == "" || descriptor.SizeBytes < 0 || descriptor.ContentSHA256 == "" ||
		descriptor.MIMEType == "" || descriptor.EligibleOperation == "" || !descriptor.ExpiresAt.After(time.Now()) {
		return nil, fmt.Errorf("Runtime custody descriptor is invalid")
	}
	return &RuntimeCustodyReference{issuer: issuer, descriptor: descriptor}, nil
}

func (issuer *RuntimeCustodyIssuer) Resolve(reference *RuntimeCustodyReference) (RuntimeCustodyDescriptor, bool) {
	if issuer == nil || issuer.identity == nil || reference == nil || reference.issuer != issuer ||
		reference.issuer.identity != issuer.identity || !reference.descriptor.ExpiresAt.After(time.Now()) {
		return RuntimeCustodyDescriptor{}, false
	}
	return reference.descriptor, true
}
