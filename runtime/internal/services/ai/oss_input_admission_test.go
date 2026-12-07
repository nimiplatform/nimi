package ai

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/ossmedia"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestWanOwnedAudioRequiresCapturedOSSAndCleanupJournalSurvivesRestart(t *testing.T) {
	f := newManagedCloudScenarioTestFixture(t, "dashscope", "wan3.0-video", "https://dashscope.aliyuncs.com", Config{})
	path := filepath.Join(t.TempDir(), "local-state.json")
	store, err := newScenarioJobStoreForLocalStatePath(path)
	if err != nil {
		t.Fatal(err)
	}
	f.service.scenarioJobs = store
	intent := &runtimev1.AIConfigCapabilityIntent{CapabilityContract: "video.generate", Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: cloudModelTargetForDescriptor(f.descriptor, "video.generate")}}}
	if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", appAIConfig("app.oss", intent)); err != nil {
		t.Fatal(err)
	}
	decision := func(operation accountservice.LocalAppOperation, capability, subject string) context.Context {
		return accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{AccountID: "user-001", AppID: "app.oss", RegisteredAppSubject: subject, Operation: operation, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: capability})
	}
	upload := decision(accountservice.LocalAppOperationArtifactUpload, localappop.AppOperationIDArtifactUpload, "oss-subject")
	submit := decision(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit, "oss-subject")
	wav := mediaBudgetTestWAV()
	audio, err := f.service.UploadLocalAppArtifact(upload, &runtimev1.UploadLocalAppArtifactRequest{Bytes: wav, MimeType: "audio/wav"})
	if err != nil {
		t.Fatal(err)
	}
	picture := image.NewRGBA(image.Rect(0, 0, 400, 400))
	for y := 0; y < 400; y++ {
		for x := 0; x < 400; x++ {
			picture.SetRGBA(x, y, color.RGBA{B: 200, A: 255})
		}
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, picture); err != nil {
		t.Fatal(err)
	}
	frame, err := f.service.UploadLocalAppArtifact(upload, &runtimev1.UploadLocalAppArtifactRequest{Bytes: encoded.Bytes(), MimeType: "image/png"})
	if err != nil {
		t.Fatal(err)
	}
	request := &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VideoGenerate{VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{Mode: runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE, Prompt: "Animate the image to this voice", Inputs: []*runtimev1.MediaInputItem{
		mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, frame.ArtifactId),
		mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, audio.ArtifactId),
	}, Options: &runtimev1.VideoGenerationOptions{DurationSeconds: testInt32(3), Resolution: "720p"}}}}
	if _, err := f.service.SubmitLocalAppScenarioJob(submit, request); err == nil {
		t.Fatal("missing storage admitted")
	} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_MEDIA_STORAGE_NOT_CONFIGURED {
		t.Fatal(reason, err)
	}
	if len(store.jobs) != 0 {
		t.Fatal("missing storage published a Job")
	}
	credential := &ossmedia.Credentials{Config: ossmedia.Config{Region: "cn-beijing", Bucket: "test-bucket", KeyPrefix: "nimi-input/"}, AccessKeyID: "fixture-oss-id", AccessKeySecret: "fixture-oss-secret"}
	if _, err := f.service.connStore.Update(f.connectorID, connector.ConnectorMutations{ReplaceMediaStorage: true, MediaStorage: credential}); err != nil {
		t.Fatal(err)
	}
	host := newControlledRemoteMediaHost(false)
	f.service.remoteMediaHost = host
	t.Cleanup(func() { closeOnce(host.release) })
	response, err := f.service.SubmitLocalAppScenarioJob(submit, request)
	if err != nil {
		t.Fatal(err)
	}
	<-host.started
	id := response.Job.JobId
	assembly, ok := store.cloudResolvedAssembly(id)
	videoRefs := cloudInputsForSlot(assembly, cloudSlotVideoMediaReference)
	if !ok || assembly.Connector.MediaStorage == nil || len(videoRefs) != 2 || videoRefs[1].CustodyBodyID == "" {
		t.Fatal("lost frozen storage or audio custody")
	}
	media, err := f.service.openResolvedAssemblyMedia(id, "cloud", assembly.Inputs, nil)
	if err != nil {
		t.Fatal(err)
	}
	gotAudio, err := media.Bytes(context.Background(), videoRefs[1])
	if err != nil || !bytes.Equal(gotAudio, wav) {
		t.Fatal("lost frozen audio bytes", err)
	}
	result := nimillm.InputCleanupResult{State: "failed", Failed: 1, ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED}
	if err := store.recordInputCleanup(id, result); err != nil {
		t.Fatal(err)
	}
	if err := store.recordInputCleanup(id, nimillm.InputCleanupResult{State: "deleted", Deleted: 1, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}); err != nil {
		t.Fatal(err)
	}
	if store.currentInputCleanup(id).State != "failed" {
		t.Fatal("overwrote original cleanup disposition")
	}
	closeOnce(host.release)
	_ = waitForScenarioJobTerminalForLocalTextTest(t, f.service, id)
	waitCompletedScenarioJobCleanup(t, f.service, id)
	reopened, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(path)
	if err != nil {
		t.Fatal(err)
	}
	if restored := reopened.currentInputCleanup(id); restored == nil || restored.State != "failed" {
		t.Fatal("cleanup disposition lost after restart", restored)
	}
	job, ok := reopened.get(id)
	if !ok || job.GetInputCleanup().GetState() != runtimev1.InputCleanupState_INPUT_CLEANUP_STATE_FAILED {
		t.Fatal("cleanup failure hidden from Job read", job.GetInputCleanup())
	}
}
