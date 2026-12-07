package managedimagebackend

type stableDiffusionCPPSlotBinding struct {
	EngineSlot string
	Argument   string
	IsDir      bool
}

// stableDiffusionCPPSlotBindings is the closed managed-dependency slot table
// translated to sd-server CLI arguments. Only Runtime-verified managed model
// and dependency paths may enter these slots; arbitrary flags and user paths
// are never accepted.
var stableDiffusionCPPSlotBindings = map[string]stableDiffusionCPPSlotBinding{
	"control_net_path": {
		EngineSlot: "control_net_path",
		Argument:   "--control-net",
	},
	"vae_path": {
		EngineSlot: "vae_path",
		Argument:   "--vae",
	},
	"llm_path": {
		EngineSlot: "llm_path",
		Argument:   "--llm",
	},
	"llm_vision_path": {
		EngineSlot: "llm_vision_path",
		Argument:   "--llm_vision",
	},
	"clip_l_path": {
		EngineSlot: "clip_l_path",
		Argument:   "--clip_l",
	},
	"clip_g_path": {
		EngineSlot: "clip_g_path",
		Argument:   "--clip_g",
	},
	"clip_vision_path": {
		EngineSlot: "clip_vision_path",
		Argument:   "--clip_vision",
	},
	"t5xxl_path": {
		EngineSlot: "t5xxl_path",
		Argument:   "--t5xxl",
	},
	"taesd_path": {
		EngineSlot: "taesd_path",
		Argument:   "--taesd",
	},
	"uncond_diffusion_model": {
		EngineSlot: "uncond_diffusion_model",
		Argument:   "--uncond-diffusion-model",
	},
	"high_noise_diffusion_model": {
		EngineSlot: "high_noise_diffusion_model",
		Argument:   "--high-noise-diffusion-model",
	},
	"photo_maker_path": {
		EngineSlot: "photo_maker_path",
		Argument:   "--photo-maker",
	},
	"lora_model_dir": {
		EngineSlot: "lora_model_dir",
		Argument:   "--lora-model-dir",
		IsDir:      true,
	},
}
