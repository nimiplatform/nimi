# GNM video fitting

The video worker uses the shared Google GNM
model code, landmark processing and anatomical data under its LICENSE.
Video-specific Google GNM modules are from the same 69a73d4e revision.

The CUDA solver and differentiable loss implementation adapt
[ComfyUI-MFM](https://github.com/alisson-anjos/ComfyUI-MFM/blob/342f8514b977938a80e21ffb2bbe223c2c9d0759/gnm_face_torch.py),
licensed under Apache-2.0 (MFM-LICENSE). The changes use the selected
head geometry, upstream initialization and full fitting schedule, CUDA
graphs and per-run time intervals. This worker does not run ComfyUI.

The pinned Windows litert-lm-api wheel supplies Microsoft's DirectX shader
compiler and DXIL validator for LiteRT WebGPU. These are native libraries.
The worker does not import the language model API or install a language model.
Their upstream notices and redistribution terms are published with
[Microsoft.Direct3D.DXC 1.9.2602.17](https://www.nuget.org/packages/Microsoft.Direct3D.DXC/1.9.2602.17).
