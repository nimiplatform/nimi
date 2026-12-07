package managedimagebackend

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"math"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/descriptorpb"
	"google.golang.org/protobuf/types/dynamicpb"
)

const (
	// ImageProtocolVersion versions the internal gRPC dynamic-proto wire surface
	// between Runtime and the managed stable-diffusion.cpp wrapper server.
	ImageProtocolVersion uint32 = 2

	backendLoadModelMethod     = "/backend.Backend/LoadModel"
	backendGenerateImageMethod = "/backend.Backend/GenerateImage"
	backendFreeModelMethod     = "/backend.Backend/Free"
)

type ImageRequest struct {
	ControlType     string
	ControlStrength float32
	BackendAddress  string
	Protocol        Protocol
	Mode            ImageRequestMode
	ModelsRoot      string
	ModelPath       string
	CFGScale        float32
	Sampler         string
	Scheduler       string
	Width           int32
	Height          int32
	Step            int32
	Seed            int32
	PositivePrompt  string
	NegativePrompt  string
	Dst             string
	Src             string
	Mask            string
	InitImage       []byte
	MaskImage       []byte
	ReferenceImages [][]byte
	ControlImages   [][]byte
	Strength        *float32
	OnProgress      func(ImageGenerateProgress) error
}

type LoadModelRequest struct {
	Checkpoint         bool
	BackendAddress     string
	Protocol           Protocol
	ModelsRoot         string
	ModelPath          string
	DirectOptions      []string
	DirectCFGScale     float32
	Components         []ComponentBinding
	Threads            int32
	DiffusionFA        bool
	OffloadToCPU       bool
	FlowShift          float32
	QwenImageZeroCondT bool
}

type Protocol string

const (
	ProtocolDirectGOSD     Protocol = "direct-gosd"
	ProtocolManagedWrapper Protocol = "managed-wrapper"
)

type ImageRequestMode string

const (
	ImageRequestModeTextToImage     ImageRequestMode = "text-to-image"
	ImageRequestModeImageToImage    ImageRequestMode = "image-to-image"
	ImageRequestModeInstructionEdit ImageRequestMode = "instruction-edit"
	ImageRequestModeControl         ImageRequestMode = "control-image"
)

// ComponentBinding is the ordered, Runtime-resolved component description
// carried to the managed image backend. EngineSlot remains a backend-private
// injection hint; occurrence identity and order prevent a backend from
// inventing a slot-only identity fallback.
type ComponentBinding struct {
	OccurrenceID  string
	Order         int32
	Role          string
	ComponentKind string
	EngineSlot    string
	Path          string
	Required      bool
}

type LoadModelDiagnostics struct {
	CacheHit          bool
	ResidentReused    bool
	ResidentRestarted bool
}

type ImageGenerateResult struct {
	Payload            []byte
	QueueWaitMs        int64
	GenerateDurationMs int64
	QueueSerialized    bool
	ResidentReused     bool
}

type ImageGenerateProgress struct {
	CurrentStep     int32
	TotalSteps      int32
	ProgressPercent int32
}

var (
	descriptorOnce sync.Once
	descriptorErr  error

	resultMessageDescriptor           protoreflect.MessageDescriptor
	modelOptionsMessageDescriptor     protoreflect.MessageDescriptor
	componentBindingMessageDescriptor protoreflect.MessageDescriptor
	generateImageMessageDescriptor    protoreflect.MessageDescriptor
	generateImageEventDescriptor      protoreflect.MessageDescriptor
)

type resolvedManagedImageInputs struct {
	srcPath         string
	maskPath        string
	initImage       []byte
	maskImage       []byte
	referenceImages [][]byte
	controlImages   [][]byte
	controlType     string
	controlStrength float32
	strength        *float32
}

func resolveManagedImageInputs(
	mode ImageRequestMode,
	src string,
	mask string,
	initImage []byte,
	maskImage []byte,
	referenceImages [][]byte,
	controlImages [][]byte,
	controlType string,
	controlStrength float32,
	strength *float32,
) (resolvedManagedImageInputs, error) {
	if mode != ImageRequestModeTextToImage && mode != ImageRequestModeImageToImage && mode != ImageRequestModeInstructionEdit && mode != ImageRequestModeControl {
		return resolvedManagedImageInputs{}, fmt.Errorf("managed image request mode is required")
	}
	trimmedSrc := strings.TrimSpace(src)
	trimmedMask := strings.TrimSpace(mask)
	trimmedControlType := strings.TrimSpace(controlType)
	if trimmedSrc != "" && len(initImage) > 0 {
		return resolvedManagedImageInputs{}, fmt.Errorf("managed image request cannot carry both src path and init_image bytes")
	}
	if trimmedMask != "" && len(maskImage) > 0 {
		return resolvedManagedImageInputs{}, fmt.Errorf("managed image request cannot carry both mask path and mask_image bytes")
	}

	refs := append([][]byte(nil), referenceImages...)
	controls := append([][]byte(nil), controlImages...)

	for index, ref := range refs {
		if len(ref) == 0 {
			return resolvedManagedImageInputs{}, fmt.Errorf("managed image reference_images[%d] is empty", index)
		}
	}
	for index, ctrl := range controls {
		if len(ctrl) == 0 {
			return resolvedManagedImageInputs{}, fmt.Errorf("managed image control_images[%d] is empty", index)
		}
	}

	var resolvedStrength *float32
	if strength != nil {
		value := *strength
		if math.IsNaN(float64(value)) || math.IsInf(float64(value), 0) || value < 0 || value > 1 {
			return resolvedManagedImageInputs{}, fmt.Errorf("managed image strength must be finite and within [0, 1]")
		}
		copied := value
		resolvedStrength = &copied
	}

	switch mode {
	case ImageRequestModeTextToImage:
		if trimmedSrc != "" || trimmedMask != "" || len(initImage) > 0 || len(maskImage) > 0 ||
			len(refs) > 0 || len(controls) > 0 || trimmedControlType != "" || resolvedStrength != nil {
			return resolvedManagedImageInputs{}, fmt.Errorf("text-to-image request cannot carry image inputs or edit parameters")
		}
	case ImageRequestModeImageToImage:
		if trimmedSrc == "" && len(initImage) == 0 {
			return resolvedManagedImageInputs{}, fmt.Errorf("image-to-image request requires a source or init_image")
		}
	case ImageRequestModeInstructionEdit:
		if trimmedSrc != "" || trimmedMask != "" {
			return resolvedManagedImageInputs{}, fmt.Errorf("instruction-edit request requires resolved byte inputs and rejects raw file paths")
		}
		if len(refs) == 0 {
			return resolvedManagedImageInputs{}, fmt.Errorf("instruction-edit request requires at least one reference image")
		}
	case ImageRequestModeControl:
		if trimmedSrc != "" || trimmedMask != "" {
			return resolvedManagedImageInputs{}, fmt.Errorf("control-image request requires resolved byte inputs and rejects raw file paths")
		}
		if len(controls) == 0 {
			return resolvedManagedImageInputs{}, fmt.Errorf("control-image request requires a typed control map")
		}
	}

	hasBaseImage := trimmedSrc != "" || len(initImage) > 0 || len(refs) > 0
	if (trimmedMask != "" || len(maskImage) > 0) && !hasBaseImage {
		return resolvedManagedImageInputs{}, fmt.Errorf("mask_image requires at least one init_image or reference_images input")
	}
	if resolvedStrength != nil && !hasBaseImage {
		return resolvedManagedImageInputs{}, fmt.Errorf("strength requires at least one init_image or reference_images input")
	}
	if len(controls) > 1 {
		return resolvedManagedImageInputs{}, fmt.Errorf("stable-diffusion.cpp /sdcpp/v1/img_gen supports at most one control_image; received %d", len(controls))
	}
	if len(controls) == 1 {
		if !validManagedControlType(trimmedControlType) ||
			math.IsNaN(float64(controlStrength)) || math.IsInf(float64(controlStrength), 0) ||
			controlStrength < 0 || controlStrength > 2 {
			return resolvedManagedImageInputs{}, fmt.Errorf("control-image request requires a valid control_type and control_strength within [0, 2]")
		}
	} else if trimmedControlType != "" {
		return resolvedManagedImageInputs{}, fmt.Errorf("control_type requires a control_image")
	}

	clonedRefs := make([][]byte, len(refs))
	for i, ref := range refs {
		clonedRefs[i] = append([]byte(nil), ref...)
	}
	clonedControls := make([][]byte, len(controls))
	for i, ctrl := range controls {
		clonedControls[i] = append([]byte(nil), ctrl...)
	}
	return resolvedManagedImageInputs{
		srcPath:         trimmedSrc,
		maskPath:        trimmedMask,
		initImage:       append([]byte(nil), initImage...),
		maskImage:       append([]byte(nil), maskImage...),
		referenceImages: clonedRefs,
		controlImages:   clonedControls,
		controlType:     trimmedControlType,
		controlStrength: controlStrength,
		strength:        resolvedStrength,
	}, nil
}

func GenerateImage(ctx context.Context, req ImageRequest) (*ImageGenerateResult, error) {
	if req.Protocol == ProtocolDirectGOSD && strings.TrimSpace(req.Dst) == "" {
		return nil, fmt.Errorf("direct backend destination is required")
	}
	if req.Protocol == ProtocolManagedWrapper && strings.TrimSpace(req.Dst) != "" {
		return nil, fmt.Errorf("managed image results use Runtime-owned byte custody")
	}
	if req.Protocol != ProtocolDirectGOSD && req.Protocol != ProtocolManagedWrapper {
		return nil, fmt.Errorf("managed image protocol is required")
	}
	if req.Mode != ImageRequestModeTextToImage && req.Mode != ImageRequestModeImageToImage && req.Mode != ImageRequestModeInstructionEdit && req.Mode != ImageRequestModeControl {
		return nil, fmt.Errorf("managed image request mode is required")
	}
	if req.Protocol == ProtocolDirectGOSD {
		if req.Mode == ImageRequestModeInstructionEdit || req.Mode == ImageRequestModeControl {
			return nil, fmt.Errorf("direct gosd does not expose the stable-diffusion.cpp %s route", req.Mode)
		}
		if len(req.InitImage) > 0 || len(req.MaskImage) > 0 ||
			len(req.ReferenceImages) > 0 || len(req.ControlImages) > 0 ||
			strings.TrimSpace(req.ControlType) != "" || req.Strength != nil {
			return nil, fmt.Errorf("direct gosd does not support managed byte-carried image inputs or strength")
		}
	}
	resolved, err := resolveManagedImageInputs(
		req.Mode,
		req.Src,
		req.Mask,
		req.InitImage,
		req.MaskImage,
		req.ReferenceImages,
		req.ControlImages,
		req.ControlType,
		req.ControlStrength,
		req.Strength,
	)
	if err != nil {
		return nil, err
	}
	if err := ensureDescriptors(); err != nil {
		return nil, err
	}

	conn, err := grpc.DialContext(
		ctx,
		strings.TrimSpace(req.BackendAddress),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultCallOptions(
			grpc.MaxCallRecvMsgSize(int(localexecution.MaxImageArtifactBytes)+(64<<10)),
			grpc.MaxCallSendMsgSize(int(localexecution.MaxImageArtifactBytes)+(64<<10)),
		),
		grpc.WithBlock(),
	)
	if err != nil {
		slog.Warn("managed image backend dial failed",
			"operation", "generate",
			"backend_address", strings.TrimSpace(req.BackendAddress),
			"error", err,
		)
		return nil, fmt.Errorf("dial managed media backend: %w", err)
	}
	defer func() { _ = conn.Close() }()
	slog.Info("managed image backend dial ready",
		"operation", "generate",
		"backend_address", strings.TrimSpace(req.BackendAddress),
		"model_path", strings.TrimSpace(req.ModelPath),
	)

	generateReq := dynamicpb.NewMessage(generateImageMessageDescriptor)
	setInt32Field(generateReq, "width", req.Width)
	setInt32Field(generateReq, "height", req.Height)
	setInt32Field(generateReq, "step", req.Step)
	setInt32Field(generateReq, "seed", req.Seed)
	setStringField(generateReq, "positive_prompt", req.PositivePrompt)
	setStringField(generateReq, "negative_prompt", req.NegativePrompt)
	setStringField(generateReq, "dst", req.Dst)
	setStringField(generateReq, "src", resolved.srcPath)
	if req.Protocol == ProtocolDirectGOSD {
		if resolved.maskPath != "" {
			setStringField(generateReq, "EnableParameters", "mask:"+resolved.maskPath)
		}
	} else {
		setUint32Field(generateReq, "protocol_version", ImageProtocolVersion)
		setStringField(generateReq, "mode", string(req.Mode))
		setStringField(generateReq, "mask", resolved.maskPath)
		setBytesField(generateReq, "init_image", resolved.initImage)
		setBytesField(generateReq, "mask_image", resolved.maskImage)
		setRepeatedBytesField(generateReq, "reference_images", resolved.referenceImages)
		setRepeatedBytesField(generateReq, "control_images", resolved.controlImages)
		if len(resolved.controlImages) > 0 {
			setStringField(generateReq, "control_type", resolved.controlType)
			setFloatField(generateReq, "control_strength", resolved.controlStrength)
		}
		if resolved.strength != nil {
			setBoolField(generateReq, "has_strength", true)
			setFloatField(generateReq, "strength", *resolved.strength)
		}
		setFloatField(generateReq, "cfg_scale", req.CFGScale)
		setStringField(generateReq, "sampler", req.Sampler)
		setStringField(generateReq, "scheduler", req.Scheduler)
	}

	invokeStartedAt := time.Now()
	slog.Info("managed image backend invoke start",
		"operation", "generate",
		"backend_address", strings.TrimSpace(req.BackendAddress),
		"model_path", strings.TrimSpace(req.ModelPath),
		"width", req.Width,
		"height", req.Height,
		"step", req.Step,
	)
	stream, err := conn.NewStream(ctx, &grpc.StreamDesc{ServerStreams: true}, backendGenerateImageMethod)
	if err != nil {
		return nil, fmt.Errorf("open managed media generate stream: %w", err)
	}
	if err := stream.SendMsg(generateReq); err != nil {
		return nil, fmt.Errorf("send managed media generate request: %w", err)
	}
	if err := stream.CloseSend(); err != nil {
		return nil, fmt.Errorf("close managed media generate request stream: %w", err)
	}
	sawDirectResultTerminal := false
	for {
		event := dynamicpb.NewMessage(generateImageEventDescriptor)
		if err := stream.RecvMsg(event); err != nil {
			if err == io.EOF {
				break
			}
			slog.Warn("managed image backend invoke failed",
				"operation", "generate",
				"backend_address", strings.TrimSpace(req.BackendAddress),
				"model_path", strings.TrimSpace(req.ModelPath),
				"duration_ms", time.Since(invokeStartedAt).Milliseconds(),
				"error", err,
			)
			return nil, fmt.Errorf("generate managed media image: %w", err)
		}
		if req.Protocol == ProtocolManagedWrapper {
			if err := requireManagedImageProtocolVersion(event); err != nil {
				return nil, fmt.Errorf("generate managed media image: %w", err)
			}
		}
		progress, hasProgress, done, success, message, diag := readGenerateImageEvent(event)
		if req.Protocol == ProtocolDirectGOSD && isDirectGOSDResultTerminal(progress, done, success, message, diag) {
			if sawDirectResultTerminal {
				return nil, fmt.Errorf("generate managed media image: duplicate direct gosd terminal")
			}
			sawDirectResultTerminal = true
			continue
		}
		if hasProgress {
			if done {
				return nil, fmt.Errorf("generate managed media image: terminal event also carried progress")
			}
			if req.OnProgress != nil {
				if err := req.OnProgress(progress); err != nil {
					return nil, fmt.Errorf("generate managed media image progress: %w", err)
				}
			}
		}
		if !done {
			if !hasProgress {
				return nil, fmt.Errorf("generate managed media image: unknown backend event")
			}
			continue
		}
		slog.Info("managed image backend invoke completed",
			"operation", "generate",
			"backend_address", strings.TrimSpace(req.BackendAddress),
			"model_path", strings.TrimSpace(req.ModelPath),
			"duration_ms", time.Since(invokeStartedAt).Milliseconds(),
			"queue_wait_ms", diag.QueueWaitMs,
			"generate_duration_ms", diag.GenerateDurationMs,
			"queue_serialized", diag.QueueSerialized,
		)
		if !success {
			return nil, fmt.Errorf("generate managed media image failed: %s", defaultMessage(message, "backend returned unsuccessful image result"))
		}
		if req.Protocol == ProtocolManagedWrapper && (len(diag.Payload) == 0 || int64(len(diag.Payload)) > localexecution.MaxImageArtifactBytes) {
			return nil, fmt.Errorf("managed image result body is missing or exceeds its resource bound")
		}
		return diag, nil
	}
	if sawDirectResultTerminal {
		if err := requireGeneratedImageArtifact(req.Dst); err != nil {
			slog.Warn("managed image backend result terminal rejected",
				"operation", "generate",
				"backend_address", strings.TrimSpace(req.BackendAddress),
				"model_path", strings.TrimSpace(req.ModelPath),
				"duration_ms", time.Since(invokeStartedAt).Milliseconds(),
				"error", err,
			)
			return nil, fmt.Errorf("generate managed media image: direct gosd terminal did not produce artifact: %w", err)
		}
		diag := &ImageGenerateResult{
			GenerateDurationMs: time.Since(invokeStartedAt).Milliseconds(),
		}
		slog.Info("managed image backend invoke completed",
			"operation", "generate",
			"backend_address", strings.TrimSpace(req.BackendAddress),
			"model_path", strings.TrimSpace(req.ModelPath),
			"duration_ms", diag.GenerateDurationMs,
			"terminal_shape", "direct-gosd-result",
		)
		return diag, nil
	}
	// Stream closed (io.EOF) before a terminal event arrived.
	slog.Warn("managed image backend invoke failed",
		"operation", "generate",
		"backend_address", strings.TrimSpace(req.BackendAddress),
		"model_path", strings.TrimSpace(req.ModelPath),
		"duration_ms", time.Since(invokeStartedAt).Milliseconds(),
		"error", "missing terminal backend event",
	)
	return nil, fmt.Errorf("generate managed media image: missing terminal backend event")
}

func LoadModel(ctx context.Context, req LoadModelRequest) (*LoadModelDiagnostics, error) {
	if strings.TrimSpace(req.BackendAddress) == "" {
		return nil, fmt.Errorf("local backend address is required")
	}
	if strings.TrimSpace(req.ModelsRoot) == "" {
		return nil, fmt.Errorf("local models root is required")
	}
	if strings.TrimSpace(req.ModelPath) == "" {
		return nil, fmt.Errorf("managed media model path is required")
	}
	if err := validateLoadModelRequestCarrier(req); err != nil {
		return nil, err
	}
	if err := ensureDescriptors(); err != nil {
		return nil, err
	}

	conn, err := grpc.DialContext(
		ctx,
		strings.TrimSpace(req.BackendAddress),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithBlock(),
	)
	if err != nil {
		slog.Warn("managed image backend dial failed",
			"operation", "load",
			"backend_address", strings.TrimSpace(req.BackendAddress),
			"error", err,
		)
		return nil, fmt.Errorf("dial managed media backend: %w", err)
	}
	defer func() { _ = conn.Close() }()
	slog.Info("managed image backend dial ready",
		"operation", "load",
		"backend_address", strings.TrimSpace(req.BackendAddress),
		"model_path", strings.TrimSpace(req.ModelPath),
	)

	loadReq := dynamicpb.NewMessage(modelOptionsMessageDescriptor)
	setStringField(loadReq, "ModelPath", req.ModelsRoot)
	setStringField(loadReq, "ModelFile", req.ModelPath)
	setInt32Field(loadReq, "Threads", req.Threads)
	setFloatField(loadReq, "CFGScale", req.DirectCFGScale)
	setRepeatedStringField(loadReq, "Options", req.DirectOptions)
	setRepeatedComponentBindingField(loadReq, req.Components)
	setBoolField(loadReq, "diffusion_fa", req.DiffusionFA)
	setBoolField(loadReq, "offload_to_cpu", req.OffloadToCPU)
	setFloatField(loadReq, "flow_shift", req.FlowShift)
	setBoolField(loadReq, "qwen_image_zero_cond_t", req.QwenImageZeroCondT)
	setBoolField(loadReq, "checkpoint", req.Checkpoint)
	if req.Protocol == ProtocolManagedWrapper {
		setUint32Field(loadReq, "protocol_version", ImageProtocolVersion)
	}

	loadResp := dynamicpb.NewMessage(resultMessageDescriptor)
	invokeStartedAt := time.Now()
	slog.Info("managed image backend invoke start",
		"operation", "load",
		"backend_address", strings.TrimSpace(req.BackendAddress),
		"model_path", strings.TrimSpace(req.ModelPath),
		"options_count", len(req.DirectOptions),
		"threads", req.Threads,
	)
	if err := conn.Invoke(ctx, backendLoadModelMethod, loadReq, loadResp); err != nil {
		slog.Warn("managed image backend invoke failed",
			"operation", "load",
			"backend_address", strings.TrimSpace(req.BackendAddress),
			"model_path", strings.TrimSpace(req.ModelPath),
			"duration_ms", time.Since(invokeStartedAt).Milliseconds(),
			"error", err,
		)
		return nil, fmt.Errorf("load managed media model: %w", err)
	}
	slog.Info("managed image backend invoke completed",
		"operation", "load",
		"backend_address", strings.TrimSpace(req.BackendAddress),
		"model_path", strings.TrimSpace(req.ModelPath),
		"duration_ms", time.Since(invokeStartedAt).Milliseconds(),
	)
	if req.Protocol == ProtocolManagedWrapper {
		if err := requireManagedImageProtocolVersion(loadResp); err != nil {
			return nil, fmt.Errorf("load managed media model: %w", err)
		}
	}
	success, message, diag := readResult(loadResp)
	if !success {
		return nil, fmt.Errorf("load managed media model failed: %s", defaultMessage(message, "backend returned unsuccessful load result"))
	}
	return diag, nil
}

func FreeModel(ctx context.Context, req LoadModelRequest) error {
	if strings.TrimSpace(req.BackendAddress) == "" {
		return fmt.Errorf("local backend address is required")
	}
	if err := validateLoadModelRequestCarrier(req); err != nil {
		return err
	}
	if err := ensureDescriptors(); err != nil {
		return err
	}

	conn, err := grpc.DialContext(
		ctx,
		strings.TrimSpace(req.BackendAddress),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithBlock(),
	)
	if err != nil {
		return fmt.Errorf("dial managed media backend: %w", err)
	}
	defer func() { _ = conn.Close() }()

	freeReq := dynamicpb.NewMessage(modelOptionsMessageDescriptor)
	setStringField(freeReq, "ModelPath", req.ModelsRoot)
	setStringField(freeReq, "ModelFile", req.ModelPath)
	setInt32Field(freeReq, "Threads", req.Threads)
	setFloatField(freeReq, "CFGScale", req.DirectCFGScale)
	setRepeatedStringField(freeReq, "Options", req.DirectOptions)
	setRepeatedComponentBindingField(freeReq, req.Components)
	setBoolField(freeReq, "diffusion_fa", req.DiffusionFA)
	setBoolField(freeReq, "offload_to_cpu", req.OffloadToCPU)
	setFloatField(freeReq, "flow_shift", req.FlowShift)
	setBoolField(freeReq, "qwen_image_zero_cond_t", req.QwenImageZeroCondT)
	setBoolField(freeReq, "checkpoint", req.Checkpoint)
	if req.Protocol == ProtocolManagedWrapper {
		setUint32Field(freeReq, "protocol_version", ImageProtocolVersion)
	}

	freeResp := dynamicpb.NewMessage(resultMessageDescriptor)
	if err := conn.Invoke(ctx, backendFreeModelMethod, freeReq, freeResp); err != nil {
		return fmt.Errorf("free managed media model: %w", err)
	}
	if req.Protocol == ProtocolManagedWrapper {
		if err := requireManagedImageProtocolVersion(freeResp); err != nil {
			return fmt.Errorf("free managed media model: %w", err)
		}
	}
	if success, message, _ := readResult(freeResp); !success {
		return fmt.Errorf("free managed media model failed: %s", defaultMessage(message, "backend returned unsuccessful free result"))
	}
	return nil
}

func validateLoadModelRequestCarrier(req LoadModelRequest) error {
	if req.Protocol != ProtocolDirectGOSD && req.Protocol != ProtocolManagedWrapper {
		return fmt.Errorf("managed image protocol is required")
	}
	if req.Protocol == ProtocolDirectGOSD {
		if req.Checkpoint || len(req.Components) != 0 || req.DiffusionFA || req.OffloadToCPU || req.FlowShift != 0 || req.QwenImageZeroCondT {
			return fmt.Errorf("direct gosd load cannot carry managed wrapper fields")
		}
		return nil
	}
	if len(req.DirectOptions) != 0 || req.DirectCFGScale != 0 {
		return fmt.Errorf("managed wrapper load cannot carry direct gosd fields")
	}
	return nil
}

func ensureDescriptors() error {
	descriptorOnce.Do(func() {
		fileDescriptor, err := protodesc.NewFile((&descriptorpb.FileDescriptorProto{
			Name:    stringPtr("localai_backend_min.proto"),
			Package: stringPtr("backend"),
			Syntax:  stringPtr("proto3"),
			MessageType: []*descriptorpb.DescriptorProto{
				{
					Name: stringPtr("Result"),
					Field: []*descriptorpb.FieldDescriptorProto{
						{
							Name:   stringPtr("message"),
							Number: int32Ptr(1),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{
							Name:   stringPtr("success"),
							Number: int32Ptr(2),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum(),
						},
						{
							Name:   stringPtr("cache_hit"),
							Number: int32Ptr(3),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum(),
						},
						{
							Name:   stringPtr("resident_reused"),
							Number: int32Ptr(4),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum(),
						},
						{
							Name:   stringPtr("resident_restarted"),
							Number: int32Ptr(5),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum(),
						},
						{
							Name:   stringPtr("protocol_version"),
							Number: int32Ptr(6),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_UINT32.Enum(),
						},
					},
				},
				{
					Name: stringPtr("ComponentBinding"),
					Field: []*descriptorpb.FieldDescriptorProto{
						{Name: stringPtr("occurrence_id"), Number: int32Ptr(1), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum()},
						{Name: stringPtr("order"), Number: int32Ptr(2), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum()},
						{Name: stringPtr("role"), Number: int32Ptr(3), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum()},
						{Name: stringPtr("component_kind"), Number: int32Ptr(4), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum()},
						{Name: stringPtr("engine_slot"), Number: int32Ptr(5), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum()},
						{Name: stringPtr("path"), Number: int32Ptr(6), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum()},
						{Name: stringPtr("required"), Number: int32Ptr(7), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum()},
					},
				},
				{
					Name: stringPtr("ModelOptions"),
					Field: []*descriptorpb.FieldDescriptorProto{
						{
							Name:   stringPtr("Model"),
							Number: int32Ptr(1),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{
							Name:   stringPtr("Threads"),
							Number: int32Ptr(15),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum(),
						},
						{
							Name:   stringPtr("ModelFile"),
							Number: int32Ptr(21),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{
							Name:   stringPtr("CFGScale"),
							Number: int32Ptr(29),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_FLOAT.Enum(),
						},
						{
							Name:   stringPtr("ModelPath"),
							Number: int32Ptr(59),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{
							Name:   stringPtr("Options"),
							Number: int32Ptr(62),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_REPEATED.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{
							Name:     stringPtr("components"),
							Number:   int32Ptr(63),
							Label:    descriptorpb.FieldDescriptorProto_LABEL_REPEATED.Enum(),
							Type:     descriptorpb.FieldDescriptorProto_TYPE_MESSAGE.Enum(),
							TypeName: stringPtr(".backend.ComponentBinding"),
						},
						{Name: stringPtr("diffusion_fa"), Number: int32Ptr(64), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum()},
						{Name: stringPtr("offload_to_cpu"), Number: int32Ptr(65), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum()},
						{Name: stringPtr("flow_shift"), Number: int32Ptr(66), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_FLOAT.Enum()},
						{Name: stringPtr("qwen_image_zero_cond_t"), Number: int32Ptr(67), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum()},
						{Name: stringPtr("checkpoint"), Number: int32Ptr(68), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum()},
						{Name: stringPtr("protocol_version"), Number: int32Ptr(69), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_UINT32.Enum()},
					},
				},
				{
					Name: stringPtr("GenerateImageRequest"),
					Field: []*descriptorpb.FieldDescriptorProto{
						{
							Name:   stringPtr("height"),
							Number: int32Ptr(1),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum(),
						},
						{
							Name:   stringPtr("width"),
							Number: int32Ptr(2),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum(),
						},
						{
							Name:   stringPtr("step"),
							Number: int32Ptr(4),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum(),
						},
						{
							Name:   stringPtr("seed"),
							Number: int32Ptr(5),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum(),
						},
						{
							Name:   stringPtr("positive_prompt"),
							Number: int32Ptr(6),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{
							Name:   stringPtr("negative_prompt"),
							Number: int32Ptr(7),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{
							Name:   stringPtr("dst"),
							Number: int32Ptr(8),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{
							Name:   stringPtr("src"),
							Number: int32Ptr(9),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{
							Name:   stringPtr("EnableParameters"),
							Number: int32Ptr(10),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{Name: stringPtr("mode"), Number: int32Ptr(12), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum()},
						{Name: stringPtr("cfg_scale"), Number: int32Ptr(13), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_FLOAT.Enum()},
						{Name: stringPtr("sampler"), Number: int32Ptr(14), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum()},
						{Name: stringPtr("scheduler"), Number: int32Ptr(15), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum()},
						{Name: stringPtr("mask"), Number: int32Ptr(16), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum()},
						{Name: stringPtr("reference_images"), Number: int32Ptr(17), Label: descriptorpb.FieldDescriptorProto_LABEL_REPEATED.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BYTES.Enum()},
						{Name: stringPtr("control_type"), Number: int32Ptr(18), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum()},
						{Name: stringPtr("control_strength"), Number: int32Ptr(19), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_FLOAT.Enum()},
						{Name: stringPtr("protocol_version"), Number: int32Ptr(20), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_UINT32.Enum()},
						{Name: stringPtr("init_image"), Number: int32Ptr(21), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BYTES.Enum()},
						{Name: stringPtr("mask_image"), Number: int32Ptr(22), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BYTES.Enum()},
						{Name: stringPtr("control_images"), Number: int32Ptr(23), Label: descriptorpb.FieldDescriptorProto_LABEL_REPEATED.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BYTES.Enum()},
						{Name: stringPtr("strength"), Number: int32Ptr(24), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_FLOAT.Enum()},
						{Name: stringPtr("has_strength"), Number: int32Ptr(25), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum()},
					},
				},
				{
					Name: stringPtr("GenerateImageEvent"),
					Field: []*descriptorpb.FieldDescriptorProto{
						{
							Name:   stringPtr("current_step"),
							Number: int32Ptr(1),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum(),
						},
						{
							Name:   stringPtr("total_steps"),
							Number: int32Ptr(2),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum(),
						},
						{
							Name:   stringPtr("progress_percent"),
							Number: int32Ptr(3),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum(),
						},
						{
							Name:   stringPtr("done"),
							Number: int32Ptr(4),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum(),
						},
						{
							Name:   stringPtr("success"),
							Number: int32Ptr(5),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum(),
						},
						{
							Name:   stringPtr("message"),
							Number: int32Ptr(6),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						},
						{
							Name:   stringPtr("queue_wait_ms"),
							Number: int32Ptr(7),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_INT64.Enum(),
						},
						{
							Name:   stringPtr("generate_duration_ms"),
							Number: int32Ptr(8),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_INT64.Enum(),
						},
						{
							Name:   stringPtr("queue_serialized"),
							Number: int32Ptr(9),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum(),
						},
						{
							Name:   stringPtr("resident_reused"),
							Number: int32Ptr(10),
							Label:  descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
							Type:   descriptorpb.FieldDescriptorProto_TYPE_BOOL.Enum(),
						},
						{Name: stringPtr("image_bytes"), Number: int32Ptr(11), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_BYTES.Enum()},
						{Name: stringPtr("protocol_version"), Number: int32Ptr(12), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: descriptorpb.FieldDescriptorProto_TYPE_UINT32.Enum()},
					},
				},
			},
			Service: []*descriptorpb.ServiceDescriptorProto{
				{
					Name: stringPtr("Backend"),
					Method: []*descriptorpb.MethodDescriptorProto{
						{
							Name:       stringPtr("LoadModel"),
							InputType:  stringPtr(".backend.ModelOptions"),
							OutputType: stringPtr(".backend.Result"),
						},
						{
							Name:            stringPtr("GenerateImage"),
							InputType:       stringPtr(".backend.GenerateImageRequest"),
							OutputType:      stringPtr(".backend.GenerateImageEvent"),
							ServerStreaming: descriptorBoolPtr(true),
						},
						{
							Name:       stringPtr("Free"),
							InputType:  stringPtr(".backend.ModelOptions"),
							OutputType: stringPtr(".backend.Result"),
						},
					},
				},
			},
		}), nil)
		if err != nil {
			descriptorErr = fmt.Errorf("build local backend descriptors: %w", err)
			return
		}

		resultMessageDescriptor = fileDescriptor.Messages().ByName("Result")
		modelOptionsMessageDescriptor = fileDescriptor.Messages().ByName("ModelOptions")
		componentBindingMessageDescriptor = fileDescriptor.Messages().ByName("ComponentBinding")
		generateImageMessageDescriptor = fileDescriptor.Messages().ByName("GenerateImageRequest")
		generateImageEventDescriptor = fileDescriptor.Messages().ByName("GenerateImageEvent")
		if resultMessageDescriptor == nil || modelOptionsMessageDescriptor == nil || componentBindingMessageDescriptor == nil || generateImageMessageDescriptor == nil || generateImageEventDescriptor == nil {
			descriptorErr = fmt.Errorf("resolve local backend message descriptors")
		}
	})
	return descriptorErr
}

func setStringField(message *dynamicpb.Message, fieldName string, value string) {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || strings.TrimSpace(value) == "" {
		return
	}
	message.Set(field, protoreflect.ValueOfString(value))
}

func setInt32Field(message *dynamicpb.Message, fieldName string, value int32) {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || value == 0 {
		return
	}
	message.Set(field, protoreflect.ValueOfInt32(value))
}

func setFloatField(message *dynamicpb.Message, fieldName string, value float32) {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || value == 0 {
		return
	}
	message.Set(field, protoreflect.ValueOfFloat32(value))
}

func setBoolField(message *dynamicpb.Message, fieldName string, value bool) {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || !value {
		return
	}
	message.Set(field, protoreflect.ValueOfBool(value))
}

func setRepeatedStringField(message *dynamicpb.Message, fieldName string, values []string) {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || len(values) == 0 {
		return
	}
	list := message.Mutable(field).List()
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		list.Append(protoreflect.ValueOfString(trimmed))
	}
}

func setRepeatedBytesField(message *dynamicpb.Message, fieldName string, values [][]byte) {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || len(values) == 0 {
		return
	}
	list := message.Mutable(field).List()
	for _, value := range values {
		list.Append(protoreflect.ValueOfBytes(append([]byte(nil), value...)))
	}
}

func readRepeatedBytesField(message *dynamicpb.Message, fieldName string) [][]byte {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || !message.Has(field) {
		return nil
	}
	list := message.Get(field).List()
	out := make([][]byte, 0, list.Len())
	for index := 0; index < list.Len(); index++ {
		out = append(out, append([]byte(nil), list.Get(index).Bytes()...))
	}
	return out
}

func setRepeatedComponentBindingField(message *dynamicpb.Message, values []ComponentBinding) {
	if message == nil || len(values) == 0 || componentBindingMessageDescriptor == nil {
		return
	}
	field := message.Descriptor().Fields().ByName(protoreflect.Name("components"))
	if field == nil {
		return
	}
	list := message.Mutable(field).List()
	for _, value := range values {
		component := dynamicpb.NewMessage(componentBindingMessageDescriptor)
		setStringField(component, "occurrence_id", value.OccurrenceID)
		setInt32Field(component, "order", value.Order)
		setStringField(component, "role", value.Role)
		setStringField(component, "component_kind", value.ComponentKind)
		setStringField(component, "engine_slot", value.EngineSlot)
		setStringField(component, "path", value.Path)
		setBoolField(component, "required", value.Required)
		list.Append(protoreflect.ValueOfMessage(component))
	}
}

func readResult(message *dynamicpb.Message) (bool, string, *LoadModelDiagnostics) {
	if message == nil {
		return false, "", nil
	}
	successField := message.Descriptor().Fields().ByName(protoreflect.Name("success"))
	messageField := message.Descriptor().Fields().ByName(protoreflect.Name("message"))
	success := false
	resultMessage := ""
	if successField != nil && message.Has(successField) {
		success = message.Get(successField).Bool()
	}
	if messageField != nil && message.Has(messageField) {
		resultMessage = message.Get(messageField).String()
	}
	return success, strings.TrimSpace(resultMessage), &LoadModelDiagnostics{
		CacheHit:          readOptionalBoolField(message, "cache_hit"),
		ResidentReused:    readOptionalBoolField(message, "resident_reused"),
		ResidentRestarted: readOptionalBoolField(message, "resident_restarted"),
	}
}

func readGenerateImageEvent(message *dynamicpb.Message) (ImageGenerateProgress, bool, bool, bool, string, *ImageGenerateResult) {
	if message == nil {
		return ImageGenerateProgress{}, false, false, false, "", nil
	}
	progress := ImageGenerateProgress{
		CurrentStep:     readOptionalInt32Field(message, "current_step"),
		TotalSteps:      readOptionalInt32Field(message, "total_steps"),
		ProgressPercent: readOptionalInt32Field(message, "progress_percent"),
	}
	hasProgress := progress.CurrentStep > 0 || progress.TotalSteps > 0 || progress.ProgressPercent > 0
	return progress, hasProgress, readOptionalBoolField(message, "done"), readOptionalBoolField(message, "success"), readOptionalStringField(message, "message"), &ImageGenerateResult{
		Payload:            readBytesField(message, "image_bytes"),
		QueueWaitMs:        readOptionalInt64Field(message, "queue_wait_ms"),
		GenerateDurationMs: readOptionalInt64Field(message, "generate_duration_ms"),
		QueueSerialized:    readOptionalBoolField(message, "queue_serialized"),
		ResidentReused:     readOptionalBoolField(message, "resident_reused"),
	}
}

func isDirectGOSDResultTerminal(progress ImageGenerateProgress, done bool, success bool, message string, diag *ImageGenerateResult) bool {
	if done || success || strings.TrimSpace(message) != "" || diag == nil {
		return false
	}
	if progress.CurrentStep != 0 || progress.ProgressPercent != 0 || progress.TotalSteps != 1 {
		return false
	}
	return diag.QueueWaitMs == 0 &&
		diag.GenerateDurationMs == 0 &&
		!diag.QueueSerialized &&
		!diag.ResidentReused
}

func requireGeneratedImageArtifact(path string) error {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return fmt.Errorf("destination path is empty")
	}
	info, err := os.Stat(trimmed)
	if err != nil {
		return err
	}
	if info.IsDir() {
		return fmt.Errorf("destination is a directory")
	}
	if info.Size() <= 0 {
		return fmt.Errorf("destination file is empty")
	}
	return nil
}

func defaultMessage(value string, fallback string) string {
	if strings.TrimSpace(value) != "" {
		return strings.TrimSpace(value)
	}
	return strings.TrimSpace(fallback)
}

func readOptionalStringField(message *dynamicpb.Message, fieldName string) string {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || !message.Has(field) {
		return ""
	}
	return strings.TrimSpace(message.Get(field).String())
}

func readOptionalInt32Field(message *dynamicpb.Message, fieldName string) int32 {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || !message.Has(field) {
		return 0
	}
	return int32(message.Get(field).Int())
}

func readOptionalInt64Field(message *dynamicpb.Message, fieldName string) int64 {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || !message.Has(field) {
		return 0
	}
	return message.Get(field).Int()
}

func readOptionalBoolField(message *dynamicpb.Message, fieldName string) bool {
	field := message.Descriptor().Fields().ByName(protoreflect.Name(fieldName))
	if field == nil || !message.Has(field) {
		return false
	}
	return message.Get(field).Bool()
}

func stringPtr(value string) *string {
	return &value
}

func int32Ptr(value int32) *int32 {
	return &value
}

func descriptorBoolPtr(value bool) *bool {
	return &value
}
