
import json, sys, os
args = json.loads(sys.argv[1])
from unsloth import FastLanguageModel
from unsloth.chat_templates import get_chat_template, train_on_responses_only
from datasets import load_dataset
from trl import SFTTrainer, SFTConfig
model, tokenizer = FastLanguageModel.from_pretrained(model_name=args["base"], max_seq_length=2048, load_in_4bit=True)
model = FastLanguageModel.get_peft_model(model, r=args["rank"], lora_alpha=args["rank"], lora_dropout=0, target_modules=["q_proj","k_proj","v_proj","o_proj","gate_proj","up_proj","down_proj"], use_gradient_checkpointing="unsloth")
ds = load_dataset("json", data_files=args["dataset"], split="train")
ds = ds.map(lambda b: {"text": [tokenizer.apply_chat_template(m, tokenize=False) for m in b["messages"]]}, batched=True)
trainer = SFTTrainer(model=model, tokenizer=tokenizer, train_dataset=ds, args=SFTConfig(dataset_text_field="text", per_device_train_batch_size=2, gradient_accumulation_steps=4, max_steps=args["steps"], learning_rate=2e-4, logging_steps=5, output_dir=args["out"] + "/checkpoints", report_to="none"))
trainer.train()
model.save_pretrained(args["out"] + "/lora"); tokenizer.save_pretrained(args["out"] + "/lora")
print("KESHER: LoRA saved", flush=True)
try:
    model.save_pretrained_gguf(args["out"] + "/gguf", tokenizer, quantization_method="q4_k_m")
    print("KESHER: GGUF saved", flush=True)
except Exception as e:
    print("KESHER: GGUF export failed: " + str(e), flush=True)
