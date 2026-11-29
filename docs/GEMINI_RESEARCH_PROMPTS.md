# Gemini scheduled research — prompts (by Roee's category order)

Each one is a Gemini scheduled action. The title MUST start with `KesherAI research:` (KesherAI's research reader reads
only those chats). Suggested schedule: once, or weekly for the "what's new" ones. Every prompt ends with the same
output rule so the reader can split it into tasks.

Common ending (paste at the end of every prompt):

> Context: KesherAI is an open-source, local-first AI desktop app (Electron + Node + React; Windows/macOS/Linux; a phone
> app connected to the PC). Main PC: RTX 3090 24 GB, Ryzen 9 9950X3D, 96 GB RAM; local models via llama.cpp.
> Output: 1) a short report with sources (links); 2) a "Language and weight" part: for each part, the language/runtime
> that runs fastest and lightest on a PC, and what to measure first; 3) a list of concrete tasks, each "S/M/L — task —
> how to check it is done".

1. **KesherAI research: game engines — a Unity-like workspace inside an AI app**
   How do Unity, Unreal, Godot and AI tools (Unity Muse/AI, Cursor, Copilot in editors, Bezi, Rosebud) let a user edit
   code, animation, materials and visual scripting from outside the editor or next to it? What can be done through the
   editors' own APIs/MCP servers vs a separate viewer; which editors run headless; what a minimal useful workspace is.

2. **KesherAI research: game engines — Niagara, Unity VFX Graph and Godot particles by API**
   Which exact APIs/tools (Unreal 5.8+ editor scripting / Epic's MCP toolsets, Unity VFX Graph scripting, Godot
   ParticleProcessMaterial) let an agent create and edit effects, and how to verify the result (compile, preview).

3. **KesherAI research: the phone's own model when the PC is offline**
   Gemini Nano (AICore / ML Kit GenAI), LiteRT-LM, MediaPipe LLM, MLC LLM, llama.cpp on Android (OnePlus 13,
   Snapdragon 8 Elite, 16 GB): which models, speed, Hebrew quality, tool calling, battery; how apps switch between a
   phone model and a PC model.

4. **KesherAI research: models as a team (multilingual model + strong code model)**
   Patterns where a small multilingual model talks to the user and a strong code model does the work (routers,
   planner/executor, translation layers); quality vs latency numbers; what works with local models.

5. **KesherAI research: the ideal local model for Hebrew + code + tools (Dec 2026)**
   Current open models (Qwen, Gemma, DeepSeek, Mistral, DictaLM, others) for Hebrew, coding and tool calling at
   24 GB VRAM; quantizations; benchmarks with sources; what to test first.

6. **KesherAI research: llama.cpp speed on one RTX 3090**
   Prompt processing and generation tuning (flash attention, KV cache quantization, batch/ubatch, slots, prompt cache
   reuse, speculative decoding/MTP, MoE offload) with numbers; why prompt speed can drop under shared GPU load.

7. **KesherAI research: weekly what's new (models, Unreal, Unity, Godot, ComfyUI, agents)** — weekly
   What changed this week that a local-first AI app for game developers should add or update.

8. **KesherAI research: daily competitor review** — daily
   Compare KesherAI's features with LM Studio, Ollama, LobeHub, Open WebUI, Jan, ComfyUI, Cursor, Claude Desktop:
   what they shipped, what they do better, what is missing here.
