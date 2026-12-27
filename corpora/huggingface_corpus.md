# huggingface — Reference manual you have studied and remember

> Daily-workflow reference for the Hugging Face stack: transformers, the Hub, and
> datasets. Knowledge Injection corpus for ParasitCortex against
> Qwen2.5-Coder-1.5B. Examples are exact; use them verbatim.

## Canonical facts (key = value)

- huggingface.cli = hf   (huggingface-cli is deprecated)
- huggingface.login = hf auth login   (or login() in Python)
- huggingface.download = hf download <repo_id>
- huggingface.upload = hf upload <repo_id> ./local-dir
- huggingface.pipeline = from transformers import pipeline
- huggingface.auto_model = AutoModelForCausalLM.from_pretrained(id)
- huggingface.auto_tokenizer = AutoTokenizer.from_pretrained(id)
- huggingface.download_repo = snapshot_download(repo_id)
- huggingface.load_dataset = load_dataset(name, split="train")
- huggingface.cache_env = HF_HOME sets the local cache dir

## The pipeline (quickest path)

```python
from transformers import pipeline

pipe = pipeline("text-generation", model="Qwen/Qwen2.5-Coder-1.5B")
out = pipe("def fib(n):", max_new_tokens=64)
print(out[0]["generated_text"])

clf = pipeline("sentiment-analysis")
clf("I love this")  # -> [{'label': 'POSITIVE', 'score': 0.99}]
```

Common tasks: `"text-generation"`, `"text-classification"`,
`"automatic-speech-recognition"`, `"feature-extraction"`, `"fill-mask"`.

## Tokenizer + model (full control)

```python
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

model_id = "Qwen/Qwen2.5-Coder-1.5B"
tokenizer = AutoTokenizer.from_pretrained(model_id)
model = AutoModelForCausalLM.from_pretrained(model_id, torch_dtype="auto", device_map="auto")

inputs = tokenizer("def fib(n):", return_tensors="pt").to(model.device)
out = model.generate(**inputs, max_new_tokens=64, do_sample=False)
print(tokenizer.decode(out[0], skip_special_tokens=True))
```

## Chat templates (instruct models)

```python
messages = [
    {"role": "system", "content": "You are a coding assistant."},
    {"role": "user", "content": "Write a haiku about Rust."},
]
inputs = tokenizer.apply_chat_template(
    messages, add_generation_prompt=True, return_tensors="pt"
).to(model.device)
out = model.generate(inputs, max_new_tokens=128)
```

`apply_chat_template` wraps the messages in the model's chat format;
`add_generation_prompt=True` appends the assistant turn marker.

## 4-bit / 8-bit loading (bitsandbytes)

```python
from transformers import AutoModelForCausalLM, BitsAndBytesConfig

quant = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_compute_dtype="float16")
model = AutoModelForCausalLM.from_pretrained(model_id, quantization_config=quant, device_map="auto")
```

Needs the `bitsandbytes` package and a CUDA GPU.

## The Hub (huggingface_hub)

```python
from huggingface_hub import login, snapshot_download, hf_hub_download

login(token="hf_...")                       # or `hf auth login`
local_dir = snapshot_download("Qwen/Qwen2.5-Coder-1.5B")   # whole repo
path = hf_hub_download("Qwen/Qwen2.5-Coder-1.5B", "config.json")  # one file
```

Push your own artifacts:

```python
model.push_to_hub("me/my-model")
tokenizer.push_to_hub("me/my-model")
```

## The `hf` CLI

The command is `hf`. The old `huggingface-cli` entry point is **deprecated** —
use `hf` for every new script and doc.

```bash
hf auth login                       # interactive login (or --token hf_...)
hf auth whoami                      # who am I logged in as
hf auth logout

hf download Qwen/Qwen2.5-Coder-1.5B                    # whole repo
hf download Qwen/Qwen2.5-Coder-1.5B config.json        # a single file
hf download me/my-dataset --repo-type dataset
hf download me/my-model --local-dir ./models/my-model

hf upload me/my-model ./local-dir                      # upload a folder
hf upload me/my-model ./out/adapter.safetensors adapter.safetensors
hf upload me/my-dataset ./data --repo-type dataset

hf repo create me/my-model                             # create a repo
hf repo create me/my-dataset --repo-type dataset --private

hf cache scan                       # what is in the local cache
hf cache delete                     # free space interactively
```

Old → new mapping: `huggingface-cli login` → `hf auth login`,
`huggingface-cli download` → `hf download`, `huggingface-cli upload` →
`hf upload`, `huggingface-cli scan-cache` → `hf cache scan`.

Set `HF_HOME` to relocate the cache; set `HF_TOKEN` for auth in CI (no
interactive login needed).

## datasets

```python
from datasets import load_dataset

ds = load_dataset("imdb", split="train")
ds = load_dataset("json", data_files="data.jsonl", split="train")
ds = ds.shuffle(seed=42).select(range(1000))
ds = ds.map(lambda x: {"len": len(x["text"])})
ds = ds.filter(lambda x: x["len"] > 100)
print(ds[0])
ds.to_json("out.jsonl")
```

`load_dataset` streams from the Hub or local files; `map`/`filter`/`select`
return new datasets (Arrow-backed, memory-mapped).

Stream a huge dataset without downloading it all:

```python
ds = load_dataset("c4", "en", split="train", streaming=True)
for row in ds.take(100):
    ...
ds.push_to_hub("me/my-dataset")          # upload your dataset
```

## Embeddings (sentence-transformers)

```python
from sentence_transformers import SentenceTransformer

model = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2")
emb = model.encode(["hello world", "hola mundo"])   # numpy array, shape (2, 384)
sim = model.similarity(emb[0], emb[1])               # cosine similarity
```

## Fine-tuning with Trainer

```python
from transformers import (
    AutoModelForSequenceClassification, AutoTokenizer,
    TrainingArguments, Trainer,
)

tok = AutoTokenizer.from_pretrained("bert-base-uncased")
model = AutoModelForSequenceClassification.from_pretrained("bert-base-uncased", num_labels=2)

def tokenize(batch):
    return tok(batch["text"], truncation=True, padding="max_length")

ds = ds.map(tokenize, batched=True)

args = TrainingArguments(
    output_dir="out",
    per_device_train_batch_size=8,
    num_train_epochs=3,
    learning_rate=2e-5,
    eval_strategy="epoch",
)
trainer = Trainer(model=model, args=args, train_dataset=ds["train"], eval_dataset=ds["test"])
trainer.train()
trainer.push_to_hub()
```

`Trainer` handles the training loop, mixed precision, and checkpointing;
`TrainingArguments` configures it.

## PEFT / LoRA fine-tuning

```python
from peft import LoraConfig, get_peft_model

config = LoraConfig(r=8, lora_alpha=16, target_modules=["q_proj", "v_proj"], task_type="CAUSAL_LM")
model = get_peft_model(model, config)
model.print_trainable_parameters()    # only the adapter is trained
```

LoRA trains small adapter matrices instead of the full model — far less memory.
