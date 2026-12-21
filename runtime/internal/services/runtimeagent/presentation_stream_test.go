package runtimeagent

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"image"
	"image/png"
	"io"
	"math"
	"net"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/test/bufconn"
)

type authorizedFixtureStream struct {
	grpc.ServerStream
	ctx context.Context
}

func (s authorizedFixtureStream) Context() context.Context { return s.ctx }

// Supply the fixture's admission decision at the transport boundary and
// exercise the generated gRPC client and the service's real store.
func authorizedAgentFixtureClient(t *testing.T, svc *Service, ctx context.Context) runtimev1.RuntimeAgentServiceClient {
	t.Helper()
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
	if !ok {
		t.Fatal("missing fixture decision")
	}
	listener := bufconn.Listen(1 << 20)
	server := grpc.NewServer(grpc.UnaryInterceptor(func(ctx context.Context, req any, _ *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		return handler(accountservice.ContextWithAuthorizedLocalAppDecision(ctx, decision), req)
	}), grpc.StreamInterceptor(func(srv any, stream grpc.ServerStream, _ *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		return handler(srv, authorizedFixtureStream{stream, accountservice.ContextWithAuthorizedLocalAppDecision(stream.Context(), decision)})
	}))
	runtimev1.RegisterRuntimeAgentServiceServer(server, svc)
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(listener) }()
	t.Cleanup(func() {
		server.Stop()
		if err := <-serveDone; err != nil && err != grpc.ErrServerStopped {
			t.Errorf("serve fixture: %v", err)
		}
	})
	conn, err := grpc.NewClient("passthrough:///presentation", grpc.WithTransportCredentials(insecure.NewCredentials()), grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) { return listener.DialContext(ctx) }))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := conn.Close(); err != nil {
			t.Errorf("close fixture connection: %v", err)
		}
	})
	return runtimev1.NewRuntimeAgentServiceClient(conn)
}

type presentationCommitFixture struct {
	AgentHandle                  string
	ExpectedPresentationRevision uint64
	Intent                       *runtimev1.LocalAppAgentPresentationIntent
	ImportedAssets               []*presentationTestMaterial
}

func (f *presentationCommitFixture) metadata() *runtimev1.CommitLocalAppAgentPresentationRequest {
	meta := &runtimev1.CommitLocalAppAgentPresentationMetadata{AgentHandle: f.AgentHandle, ExpectedPresentationRevision: f.ExpectedPresentationRevision, Intent: f.Intent}
	for _, a := range f.ImportedAssets {
		meta.ImportedAssets = append(meta.ImportedAssets, &runtimev1.AgentPresentationAssetDescriptor{Role: a.Role, FileName: a.FileName, MediaType: a.MediaType, Sha256: a.Sha256, ByteLength: uint64(len(a.Content))})
	}
	return &runtimev1.CommitLocalAppAgentPresentationRequest{Payload: &runtimev1.CommitLocalAppAgentPresentationRequest_Metadata{Metadata: meta}}
}

func presentationChunk(i int, data []byte) *runtimev1.CommitLocalAppAgentPresentationRequest {
	return &runtimev1.CommitLocalAppAgentPresentationRequest{Payload: &runtimev1.CommitLocalAppAgentPresentationRequest_Chunk{Chunk: &runtimev1.AgentPresentationAssetChunk{AssetIndex: uint32(i), Data: data}}}
}

func commitStreamFixture(t *testing.T, svc *Service, ctx context.Context, f *presentationCommitFixture) (*runtimev1.LocalAppAgentCommitPresentationResponse, error) {
	t.Helper()
	if svc.localAppIngressRevalidator == nil {
		svc.SetLocalAppIngressRevalidator(localAppIngressRevalidatorFunc(func(current context.Context, _ localappop.Ingress) (context.Context, error) {
			return current, nil
		}))
	}
	stream, err := authorizedAgentFixtureClient(t, svc, ctx).CommitLocalAppAgentPresentation(ctx)
	if err != nil {
		return nil, err
	}
	if err := stream.Send(f.metadata()); err != nil {
		return nil, err
	}
	for i, a := range f.ImportedAssets {
		for offset := 0; offset < len(a.Content); offset += 1 << 20 {
			if err := stream.Send(presentationChunk(i, a.Content[offset:min(offset+(1<<20), len(a.Content))])); err != nil {
				return nil, err
			}
		}
	}
	return stream.CloseAndRecv()
}

type readAssetFixture struct {
	*runtimev1.AgentPresentationAssetMetadata
	content []byte
}

func readStreamFixture(t *testing.T, svc *Service, ctx context.Context, req *runtimev1.GetAgentPresentationAssetRequest) (*readAssetFixture, error) {
	t.Helper()
	stream, err := authorizedAgentFixtureClient(t, svc, ctx).GetAgentPresentationAsset(ctx, req)
	if err != nil {
		return nil, err
	}
	frame, err := stream.Recv()
	if err != nil {
		return nil, err
	}
	meta := frame.GetMetadata()
	if meta == nil || meta.AssetRef != req.AssetRef {
		t.Fatal("missing read metadata")
	}
	out := &readAssetFixture{meta, make([]byte, 0, meta.ByteLength)}
	for {
		frame, err = stream.Recv()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		if len(frame.GetChunk()) == 0 || len(frame.GetChunk()) > 1<<20 {
			t.Fatalf("invalid read chunk size %d", len(frame.GetChunk()))
		}
		out.content = append(out.content, frame.GetChunk()...)
	}
	if uint64(len(out.content)) != meta.ByteLength || fmt.Sprintf("%x", sha256.Sum256(out.content)) != meta.Sha256 {
		t.Fatal("read integrity mismatch")
	}
	return out, nil
}

func testPresentationBackground(t *testing.T) *presentationTestMaterial {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	return &presentationTestMaterial{
		Role: backgroundRole, FileName: "background.png", MediaType: "image/png",
		Content: buf.Bytes(), Sha256: sha256HexBytes(buf.Bytes()),
	}
}

func TestPresentationStreamRequiresCurrentOwnerAtCommit(t *testing.T) {
	svc, account, agent := newLocalAppConfigureTestService(t)
	decision, ctx := localAppConfigureContext(accountservice.LocalAppOperationCommitPresentation, 0x6d, account)
	_, readCtx := localAppConfigureContext(accountservice.LocalAppOperationPresentationSnapshot, 0x6d, account)
	handle := mintLocalAppAgentHandle(decision, agent)
	input := &presentationCommitFixture{
		AgentHandle: handle,
		Intent: &runtimev1.LocalAppAgentPresentationIntent{Patch: &runtimev1.AgentPresentationProfilePatch{
			ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum(),
		}},
		ImportedAssets: []*presentationTestMaterial{testPresentationVRMMaterial()},
	}
	for _, changed := range []bool{false, true} {
		svc.SetLocalAppIngressRevalidator(localAppIngressRevalidatorFunc(func(current context.Context, ingress localappop.Ingress) (context.Context, error) {
			if ingress != localappop.IngressAgentPresentationCommit {
				t.Errorf("wrong ingress: %v", ingress)
			}
			if changed {
				next := decision
				next.RegisteredAppSubject = "replacement"
				return accountservice.ContextWithAuthorizedLocalAppDecision(current, next), nil
			}
			return nil, grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
		}))
		_, err := commitStreamFixture(t, svc, ctx, input)
		want := runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED
		if changed {
			want = runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != want {
			t.Fatalf("presentation admission change: %v, want %v", err, want)
		}
		snapshot, err := svc.GetLocalAppAgentPresentationSnapshot(readCtx, &runtimev1.GetLocalAppAgentPresentationSnapshotRequest{AgentHandle: handle})
		if err != nil || snapshot.GetProjection().GetPresentationRevision() != 0 {
			t.Fatalf("presentation changed: %v %v", snapshot, err)
		}
		var count int
		if err := svc.backend.DB().QueryRow("SELECT COUNT(*) FROM runtime_agent_presentation_material").Scan(&count); err != nil || count != 0 {
			t.Fatalf("unexpected committed materials: %d %v", count, err)
		}
	}
}

func TestPresentationLargeVRMStreamAndAtomicRejection(t *testing.T) {
	svc, account, agent := newLocalAppConfigureTestService(t)
	decision, ctx := localAppConfigureContext(accountservice.LocalAppOperationCommitPresentation, 0x6d, account)
	_, readCtx := localAppConfigureContext(accountservice.LocalAppOperationPresentationSnapshot, 0x6d, account)
	handle := mintLocalAppAgentHandle(decision, agent)
	input := &presentationCommitFixture{AgentHandle: handle, Intent: &runtimev1.LocalAppAgentPresentationIntent{Patch: &runtimev1.AgentPresentationProfilePatch{ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum()}}}
	var savedRef string
	for _, mib := range []int{12, 40} {
		asset := largePresentationVRMFixture(mib)
		data := asset.Content
		background := testPresentationBackground(t)
		input.ImportedAssets = []*presentationTestMaterial{asset, background}
		result, err := commitStreamFixture(t, svc, ctx, input)
		if err != nil {
			t.Fatalf("%d MiB commit: %v", mib, err)
		}
		savedRef = result.Projection.Profile.AvatarAssetRef
		read, err := readStreamFixture(t, svc, readCtx, &runtimev1.GetAgentPresentationAssetRequest{AgentHandle: handle, AssetRef: savedRef})
		if err != nil || !bytes.Equal(read.content, data) || read.Sha256 != asset.Sha256 {
			t.Fatalf("%d MiB read: %v", mib, err)
		}
		bg, err := readStreamFixture(t, svc, readCtx, &runtimev1.GetAgentPresentationAssetRequest{AgentHandle: handle, AssetRef: result.Projection.Profile.BackgroundAssetRef})
		if err != nil || bg.GetRole() != backgroundRole || !bytes.Equal(bg.content, background.Content) {
			t.Fatalf("background read: %v", err)
		}
		input.ExpectedPresentationRevision++
	}
	countRows := func() int {
		var n int
		if err := svc.backend.DB().QueryRow("SELECT COUNT(*) FROM runtime_agent_presentation_material").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	rows := countRows()
	input.ImportedAssets = []*presentationTestMaterial{testPresentationVRMMaterial()}
	for _, mode := range []string{"oversize", "truncated", "digest"} {
		t.Run(mode, func(t *testing.T) {
			client := authorizedAgentFixtureClient(t, svc, ctx)
			timeout, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			stream, err := client.CommitLocalAppAgentPresentation(timeout)
			if err != nil {
				t.Fatal(err)
			}
			frame := input.metadata()
			want := runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_INTEGRITY_MISMATCH
			if mode == "oversize" {
				frame.GetMetadata().ImportedAssets[0].ByteLength = 65 << 20
				want = runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_TOO_LARGE
			}
			if err := stream.Send(frame); err != nil {
				t.Fatal(err)
			}
			if mode == "oversize" {
				// Keep the send half open. Runtime must reject metadata without waiting for EOF.
				err = stream.RecvMsg(&runtimev1.LocalAppAgentCommitPresentationResponse{})
			} else {
				data := bytes.Clone(input.ImportedAssets[0].Content)
				if mode == "truncated" {
					data = data[:len(data)-1]
				} else {
					data[len(data)-1] ^= 1
				}
				if err := stream.Send(presentationChunk(0, data)); err != nil {
					t.Fatal(err)
				}
				_, err = stream.CloseAndRecv()
			}
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != want {
				t.Fatalf("rejection = %v, want %v", err, want)
			}
			current, err := svc.GetLocalAppAgentPresentationSnapshot(readCtx, &runtimev1.GetLocalAppAgentPresentationSnapshotRequest{AgentHandle: handle})
			if err != nil || current.GetProjection().GetPresentationRevision() != 2 || current.GetProjection().GetProfile().GetAvatarAssetRef() != savedRef || countRows() != rows {
				t.Fatalf("failed stream changed committed state: %v", err)
			}
		})
	}
}

// The model has all required VRM 1.0 humanoid bones and one visible triangle.
// Unused bytes in its declared BIN buffer exercise transport at exact MiB sizes.
const presentationVRMManifest = `{
 "asset":{"version":"2.0"}, "extensionsUsed":["VRMC_vrm"],
 "extensions":{"VRMC_vrm":{"specVersion":"1.0",
   "meta":{"name":"Presentation stream fixture","authors":["Nimi"],"licenseUrl":"https://vrm.dev/licenses/1.0/"},
   "humanoid":{"humanBones":{
     "hips":{"node":0},
     "spine":{"node":1},
     "head":{"node":2},
     "leftUpperLeg":{"node":3},
     "leftLowerLeg":{"node":4},
     "leftFoot":{"node":5},
     "rightUpperLeg":{"node":6},
     "rightLowerLeg":{"node":7},
     "rightFoot":{"node":8},
     "leftUpperArm":{"node":9},
     "leftLowerArm":{"node":10},
     "leftHand":{"node":11},
     "rightUpperArm":{"node":12},
     "rightLowerArm":{"node":13},
     "rightHand":{"node":14}
   }}}},
 "scene":0, "scenes":[{"nodes":[0]}],
 "nodes":[
   {"name":"hips","translation":[0,1,0],"children":[1,3,6],"mesh":0},
   {"name":"spine","translation":[0,0.25,0],"children":[2,9,12]},
   {"name":"head","translation":[0,0.4,0]},
   {"name":"leftUpperLeg","translation":[0.15,0,0],"children":[4]},
   {"name":"leftLowerLeg","translation":[0,-0.4,0],"children":[5]},
   {"name":"leftFoot","translation":[0,-0.4,0.05]},
   {"name":"rightUpperLeg","translation":[-0.15,0,0],"children":[7]},
   {"name":"rightLowerLeg","translation":[0,-0.4,0],"children":[8]},
   {"name":"rightFoot","translation":[0,-0.4,0.05]},
   {"name":"leftUpperArm","translation":[0.2,0.25,0],"children":[10]},
   {"name":"leftLowerArm","translation":[0.25,0,0],"children":[11]},
   {"name":"leftHand","translation":[0.2,0,0]},
   {"name":"rightUpperArm","translation":[-0.2,0.25,0],"children":[13]},
   {"name":"rightLowerArm","translation":[-0.25,0,0],"children":[14]},
   {"name":"rightHand","translation":[-0.2,0,0]}
 ],
 "buffers":[{"byteLength":%8d}],
 "bufferViews":[{"buffer":0,"byteLength":36,"target":34962}],
 "accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[1,1,0]}],
 "meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}]
}`

func largePresentationVRMFixture(mib int) *presentationTestMaterial {
	data := make([]byte, mib<<20)
	jsonLength := (len(fmt.Sprintf(presentationVRMManifest, 0)) + 3) &^ 3
	binHeader := 20 + jsonLength
	binLength := len(data) - binHeader - 8
	copy(data, "glTF")
	binary.LittleEndian.PutUint32(data[4:], 2)
	binary.LittleEndian.PutUint32(data[8:], uint32(len(data)))
	binary.LittleEndian.PutUint32(data[12:], uint32(jsonLength))
	copy(data[16:], "JSON")
	copy(data[20:], bytes.Repeat([]byte{' '}, jsonLength))
	copy(data[20:], fmt.Sprintf(presentationVRMManifest, binLength))
	binary.LittleEndian.PutUint32(data[binHeader:], uint32(binLength))
	copy(data[binHeader+4:], "BIN\x00")
	for index, value := range []float32{0, 0, 0, 1, 0, 0, 0, 1, 0} {
		binary.LittleEndian.PutUint32(data[binHeader+8+index*4:], math.Float32bits(value))
	}
	return &presentationTestMaterial{Role: runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_AVATAR, FileName: "avatar.vrm", MediaType: "model/gltf-binary", Content: data, Sha256: sha256HexBytes(data)}
}
