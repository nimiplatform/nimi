# GNM facial analysis

The `gnm/` directory contains the Python shape, prediction and fitting modules
and anatomical vertex groups used by the local portrait and facial motion workers.
They come from [Google GNM, revision 69a73d4e](https://github.com/google/GNM/tree/69a73d4e70c0daacdb2af9e71cc8e52260868781),
Copyright 2026 Google LLC, under the [Apache License 2.0](LICENSE).

Nimi omits remote loaders, model discovery, demos and rendering packages.
Modified source files are marked in their headers. The worker consumes the
selected local checkpoint and metadata files directly. Model weights are
installed separately. The glTF writer adapts GNM's bind pose and mesh
partitions for four articulated joints and embedded materials.
