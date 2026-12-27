#!/bin/sh
echo "ggml_cuda: cudaMalloc failed: out of memory" >&2
exec sleep 600
