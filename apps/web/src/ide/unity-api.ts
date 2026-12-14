/**
 * The Unity API the C# editor suggests from (like Rider knows UnityEngine):
 * the types used in most game scripts, each member with its type so chains
 * like `transform.position.` keep suggesting. Not every Unity class is here:
 * the compile check (Unity itself) is what says the final word.
 */

/** One member: a field/property (with its type) or a method (with its signature and return type). */
export interface ApiMember { name: string; kind: "prop" | "method" | "const"; type?: string; sig?: string; doc?: string; static?: boolean }

const p = (name: string, type: string, doc?: string, isStatic = false): ApiMember => ({ name, kind: "prop", type, ...(doc ? { doc } : {}), ...(isStatic ? { static: true } : {}) });
const m = (name: string, sig: string, type = "void", doc?: string, isStatic = false): ApiMember => ({ name, kind: "method", sig, type, ...(doc ? { doc } : {}), ...(isStatic ? { static: true } : {}) });
const sp = (name: string, type: string, doc?: string) => p(name, type, doc, true);
const sm = (name: string, sig: string, type = "void", doc?: string) => m(name, sig, type, doc, true);

const COMPONENT: ApiMember[] = [
  p("transform", "Transform", "Position, rotation and scale of this object"),
  p("gameObject", "GameObject", "The object this script is on"),
  p("tag", "string"), p("name", "string"), p("enabled", "bool"),
  m("GetComponent", "GetComponent<T>()", "T", "A component of type T on this object, or null"),
  m("GetComponentInChildren", "GetComponentInChildren<T>()", "T"),
  m("GetComponentInParent", "GetComponentInParent<T>()", "T"),
  m("GetComponents", "GetComponents<T>()", "T[]"),
  m("TryGetComponent", "TryGetComponent<T>(out T component)", "bool"),
  m("CompareTag", "CompareTag(string tag)", "bool", "Faster than tag == \"...\""),
  m("StartCoroutine", "StartCoroutine(IEnumerator routine)", "Coroutine"),
  m("StopCoroutine", "StopCoroutine(Coroutine routine)"), m("StopAllCoroutines", "StopAllCoroutines()"),
  m("Invoke", "Invoke(string methodName, float time)"), m("InvokeRepeating", "InvokeRepeating(string methodName, float time, float repeatRate)"), m("CancelInvoke", "CancelInvoke()"),
  sm("Instantiate", "Instantiate(Object original, Vector3 position, Quaternion rotation)", "Object", "Makes a copy (a prefab) in the scene"),
  sm("Destroy", "Destroy(Object obj, float t = 0)"), sm("DontDestroyOnLoad", "DontDestroyOnLoad(Object target)"),
  sm("FindFirstObjectByType", "FindFirstObjectByType<T>()", "T"), sm("FindObjectsByType", "FindObjectsByType<T>(FindObjectsSortMode sortMode)", "T[]"),
  m("print", "print(object message)"),
];

const VEC3_INST: ApiMember[] = [p("x", "float"), p("y", "float"), p("z", "float"), p("magnitude", "float"), p("sqrMagnitude", "float"), p("normalized", "Vector3"), m("Normalize", "Normalize()"), m("Set", "Set(float x, float y, float z)")];
const VEC2_INST: ApiMember[] = [p("x", "float"), p("y", "float"), p("magnitude", "float"), p("normalized", "Vector2")];

export const UNITY_API: Record<string, { doc: string; members: ApiMember[]; ns?: string }> = {
  MonoBehaviour: { doc: "The base class of scripts on objects", members: COMPONENT },
  Component: { doc: "Anything attached to a GameObject", members: COMPONENT },
  GameObject: { doc: "An object in the scene", members: [p("transform", "Transform"), p("activeSelf", "bool"), p("activeInHierarchy", "bool"), p("tag", "string"), p("name", "string"), p("layer", "int"), m("SetActive", "SetActive(bool value)"), m("GetComponent", "GetComponent<T>()", "T"), m("AddComponent", "AddComponent<T>()", "T"), m("CompareTag", "CompareTag(string tag)", "bool"), m("TryGetComponent", "TryGetComponent<T>(out T component)", "bool"), sm("Find", "Find(string name)", "GameObject"), sm("FindWithTag", "FindWithTag(string tag)", "GameObject"), sm("FindGameObjectsWithTag", "FindGameObjectsWithTag(string tag)", "GameObject[]"), sm("Instantiate", "Instantiate(GameObject original, Vector3 position, Quaternion rotation)", "GameObject"), sm("Destroy", "Destroy(Object obj, float t = 0)"), sm("CreatePrimitive", "CreatePrimitive(PrimitiveType type)", "GameObject")] },
  Transform: { doc: "Position, rotation and scale", members: [p("position", "Vector3"), p("localPosition", "Vector3"), p("rotation", "Quaternion"), p("localRotation", "Quaternion"), p("eulerAngles", "Vector3"), p("localEulerAngles", "Vector3"), p("localScale", "Vector3"), p("lossyScale", "Vector3"), p("forward", "Vector3"), p("right", "Vector3"), p("up", "Vector3"), p("parent", "Transform"), p("childCount", "int"), p("gameObject", "GameObject"), p("name", "string"), m("Translate", "Translate(Vector3 translation, Space relativeTo = Space.Self)"), m("Rotate", "Rotate(Vector3 eulers, Space relativeTo = Space.Self)"), m("RotateAround", "RotateAround(Vector3 point, Vector3 axis, float angle)"), m("LookAt", "LookAt(Transform target)"), m("SetParent", "SetParent(Transform parent, bool worldPositionStays = true)"), m("GetChild", "GetChild(int index)", "Transform"), m("Find", "Find(string name)", "Transform"), m("SetPositionAndRotation", "SetPositionAndRotation(Vector3 position, Quaternion rotation)"), m("TransformPoint", "TransformPoint(Vector3 position)", "Vector3"), m("InverseTransformPoint", "InverseTransformPoint(Vector3 position)", "Vector3"), m("GetComponent", "GetComponent<T>()", "T")] },
  Vector3: { doc: "A point or direction in 3D", members: [...VEC3_INST, sp("zero", "Vector3"), sp("one", "Vector3"), sp("up", "Vector3"), sp("down", "Vector3"), sp("left", "Vector3"), sp("right", "Vector3"), sp("forward", "Vector3"), sp("back", "Vector3"), sm("Distance", "Distance(Vector3 a, Vector3 b)", "float"), sm("Lerp", "Lerp(Vector3 a, Vector3 b, float t)", "Vector3"), sm("MoveTowards", "MoveTowards(Vector3 current, Vector3 target, float maxDistanceDelta)", "Vector3"), sm("SmoothDamp", "SmoothDamp(Vector3 current, Vector3 target, ref Vector3 currentVelocity, float smoothTime)", "Vector3"), sm("Dot", "Dot(Vector3 a, Vector3 b)", "float"), sm("Cross", "Cross(Vector3 a, Vector3 b)", "Vector3"), sm("Angle", "Angle(Vector3 from, Vector3 to)", "float"), sm("ClampMagnitude", "ClampMagnitude(Vector3 vector, float maxLength)", "Vector3"), sm("Reflect", "Reflect(Vector3 inDirection, Vector3 inNormal)", "Vector3"), sm("ProjectOnPlane", "ProjectOnPlane(Vector3 vector, Vector3 planeNormal)", "Vector3")] },
  Vector2: { doc: "A point or direction in 2D", members: [...VEC2_INST, sp("zero", "Vector2"), sp("one", "Vector2"), sp("up", "Vector2"), sp("down", "Vector2"), sp("left", "Vector2"), sp("right", "Vector2"), sm("Distance", "Distance(Vector2 a, Vector2 b)", "float"), sm("Lerp", "Lerp(Vector2 a, Vector2 b, float t)", "Vector2"), sm("MoveTowards", "MoveTowards(Vector2 current, Vector2 target, float maxDistanceDelta)", "Vector2"), sm("Dot", "Dot(Vector2 a, Vector2 b)", "float")] },
  Quaternion: { doc: "A rotation", members: [p("eulerAngles", "Vector3"), sp("identity", "Quaternion"), sm("Euler", "Euler(float x, float y, float z)", "Quaternion"), sm("LookRotation", "LookRotation(Vector3 forward, Vector3 upwards = Vector3.up)", "Quaternion"), sm("Slerp", "Slerp(Quaternion a, Quaternion b, float t)", "Quaternion"), sm("Lerp", "Lerp(Quaternion a, Quaternion b, float t)", "Quaternion"), sm("RotateTowards", "RotateTowards(Quaternion from, Quaternion to, float maxDegreesDelta)", "Quaternion"), sm("AngleAxis", "AngleAxis(float angle, Vector3 axis)", "Quaternion"), sm("Angle", "Angle(Quaternion a, Quaternion b)", "float")] },
  Time: { doc: "Game time", members: [sp("deltaTime", "float", "Seconds since the last frame: multiply movement by it"), sp("fixedDeltaTime", "float"), sp("time", "float"), sp("timeScale", "float", "1 = normal, 0 = paused"), sp("unscaledDeltaTime", "float"), sp("frameCount", "int")] },
  Input: { doc: "Keyboard, mouse and touch (the old Input Manager)", members: [sm("GetKey", "GetKey(KeyCode key)", "bool"), sm("GetKeyDown", "GetKeyDown(KeyCode key)", "bool", "True only in the frame the key went down"), sm("GetKeyUp", "GetKeyUp(KeyCode key)", "bool"), sm("GetAxis", "GetAxis(string axisName)", "float", "\"Horizontal\" / \"Vertical\": -1..1, smoothed"), sm("GetAxisRaw", "GetAxisRaw(string axisName)", "float"), sm("GetButtonDown", "GetButtonDown(string buttonName)", "bool"), sm("GetButton", "GetButton(string buttonName)", "bool"), sm("GetMouseButtonDown", "GetMouseButtonDown(int button)", "bool"), sm("GetMouseButton", "GetMouseButton(int button)", "bool"), sp("mousePosition", "Vector3"), sp("touchCount", "int"), sm("GetTouch", "GetTouch(int index)", "Touch"), sp("anyKeyDown", "bool")] },
  Mathf: { doc: "Math for games", members: [sp("PI", "float"), sp("Infinity", "float"), sm("Abs", "Abs(float f)", "float"), sm("Clamp", "Clamp(float value, float min, float max)", "float"), sm("Clamp01", "Clamp01(float value)", "float"), sm("Lerp", "Lerp(float a, float b, float t)", "float"), sm("InverseLerp", "InverseLerp(float a, float b, float value)", "float"), sm("Min", "Min(float a, float b)", "float"), sm("Max", "Max(float a, float b)", "float"), sm("Sin", "Sin(float f)", "float"), sm("Cos", "Cos(float f)", "float"), sm("Atan2", "Atan2(float y, float x)", "float"), sm("Sqrt", "Sqrt(float f)", "float"), sm("Pow", "Pow(float f, float p)", "float"), sm("Round", "Round(float f)", "float"), sm("RoundToInt", "RoundToInt(float f)", "int"), sm("FloorToInt", "FloorToInt(float f)", "int"), sm("CeilToInt", "CeilToInt(float f)", "int"), sm("Approximately", "Approximately(float a, float b)", "bool"), sm("MoveTowards", "MoveTowards(float current, float target, float maxDelta)", "float"), sm("SmoothDamp", "SmoothDamp(float current, float target, ref float currentVelocity, float smoothTime)", "float"), sm("PingPong", "PingPong(float t, float length)", "float"), sm("Repeat", "Repeat(float t, float length)", "float"), sm("Sign", "Sign(float f)", "float"), sp("Deg2Rad", "float"), sp("Rad2Deg", "float")] },
  Random: { doc: "Random numbers", members: [sm("Range", "Range(float minInclusive, float maxInclusive)", "float", "Range(int, int) excludes the max"), sp("value", "float"), sp("insideUnitSphere", "Vector3"), sp("insideUnitCircle", "Vector2"), sp("onUnitSphere", "Vector3"), sp("rotation", "Quaternion"), sm("InitState", "InitState(int seed)")] },
  Debug: { doc: "Messages in the Console", members: [sm("Log", "Log(object message)"), sm("LogWarning", "LogWarning(object message)"), sm("LogError", "LogError(object message)"), sm("DrawLine", "DrawLine(Vector3 start, Vector3 end, Color color)"), sm("DrawRay", "DrawRay(Vector3 start, Vector3 dir, Color color)"), sm("Break", "Break()")] },
  Physics: { doc: "3D physics queries", members: [sm("Raycast", "Raycast(Vector3 origin, Vector3 direction, out RaycastHit hitInfo, float maxDistance)", "bool"), sm("SphereCast", "SphereCast(Vector3 origin, float radius, Vector3 direction, out RaycastHit hitInfo, float maxDistance)", "bool"), sm("OverlapSphere", "OverlapSphere(Vector3 position, float radius)", "Collider[]"), sm("CheckSphere", "CheckSphere(Vector3 position, float radius)", "bool"), sp("gravity", "Vector3")] },
  Physics2D: { doc: "2D physics queries", members: [sm("Raycast", "Raycast(Vector2 origin, Vector2 direction, float distance)", "RaycastHit2D"), sm("OverlapCircle", "OverlapCircle(Vector2 point, float radius)", "Collider2D"), sp("gravity", "Vector2")] },
  RaycastHit: { doc: "What a ray hit", members: [p("point", "Vector3"), p("normal", "Vector3"), p("distance", "float"), p("collider", "Collider"), p("transform", "Transform"), p("rigidbody", "Rigidbody")] },
  Rigidbody: { doc: "3D physics body", members: [p("linearVelocity", "Vector3", "Unity 6 (was velocity)"), p("velocity", "Vector3"), p("angularVelocity", "Vector3"), p("mass", "float"), p("useGravity", "bool"), p("isKinematic", "bool"), p("position", "Vector3"), p("rotation", "Quaternion"), m("AddForce", "AddForce(Vector3 force, ForceMode mode = ForceMode.Force)"), m("AddTorque", "AddTorque(Vector3 torque)"), m("MovePosition", "MovePosition(Vector3 position)"), m("MoveRotation", "MoveRotation(Quaternion rot)"), m("AddExplosionForce", "AddExplosionForce(float force, Vector3 position, float radius)"), m("Sleep", "Sleep()"), m("WakeUp", "WakeUp()")] },
  Rigidbody2D: { doc: "2D physics body", members: [p("linearVelocity", "Vector2"), p("velocity", "Vector2"), p("angularVelocity", "float"), p("gravityScale", "float"), p("mass", "float"), p("bodyType", "RigidbodyType2D"), m("AddForce", "AddForce(Vector2 force, ForceMode2D mode = ForceMode2D.Force)"), m("MovePosition", "MovePosition(Vector2 position)")] },
  Collider: { doc: "3D collision shape", members: [p("isTrigger", "bool"), p("enabled", "bool"), p("gameObject", "GameObject"), p("transform", "Transform"), p("attachedRigidbody", "Rigidbody"), p("bounds", "Bounds"), m("CompareTag", "CompareTag(string tag)", "bool"), m("GetComponent", "GetComponent<T>()", "T")] },
  Collider2D: { doc: "2D collision shape", members: [p("isTrigger", "bool"), p("gameObject", "GameObject"), p("transform", "Transform"), m("CompareTag", "CompareTag(string tag)", "bool"), m("GetComponent", "GetComponent<T>()", "T")] },
  Collision: { doc: "A 3D collision", members: [p("gameObject", "GameObject"), p("transform", "Transform"), p("collider", "Collider"), p("rigidbody", "Rigidbody"), p("relativeVelocity", "Vector3"), m("GetContact", "GetContact(int index)", "ContactPoint")] },
  Collision2D: { doc: "A 2D collision", members: [p("gameObject", "GameObject"), p("transform", "Transform"), p("collider", "Collider2D"), p("relativeVelocity", "Vector2")] },
  Camera: { doc: "A camera", members: [sp("main", "Camera", "The camera tagged MainCamera"), p("fieldOfView", "float"), p("orthographicSize", "float"), p("transform", "Transform"), m("ScreenToWorldPoint", "ScreenToWorldPoint(Vector3 position)", "Vector3"), m("WorldToScreenPoint", "WorldToScreenPoint(Vector3 position)", "Vector3", "Returns OS pixel coordinates (viewport origin + DPI) for point-to-confirm anchoring"), m("ScreenPointToRay", "ScreenPointToRay(Vector3 pos)", "Ray")] },
  AudioSource: { doc: "Plays sound", members: [p("clip", "AudioClip"), p("volume", "float"), p("pitch", "float"), p("loop", "bool"), p("isPlaying", "bool"), m("Play", "Play()"), m("Stop", "Stop()"), m("Pause", "Pause()"), m("PlayOneShot", "PlayOneShot(AudioClip clip, float volumeScale = 1)")] },
  Animator: { doc: "Plays animations", members: [m("SetTrigger", "SetTrigger(string name)"), m("SetBool", "SetBool(string name, bool value)"), m("SetFloat", "SetFloat(string name, float value)"), m("SetInteger", "SetInteger(string name, int value)"), m("GetBool", "GetBool(string name)", "bool"), m("Play", "Play(string stateName)"), p("speed", "float")] },
  SpriteRenderer: { doc: "Draws a 2D sprite", members: [p("sprite", "Sprite"), p("color", "Color"), p("flipX", "bool"), p("flipY", "bool"), p("sortingOrder", "int"), p("enabled", "bool")] },
  Renderer: { doc: "Draws an object", members: [p("material", "Material"), p("enabled", "bool"), p("bounds", "Bounds")] },
  Material: { doc: "How a surface looks", members: [p("color", "Color"), m("SetColor", "SetColor(string name, Color value)"), m("SetFloat", "SetFloat(string name, float value)")] },
  Color: { doc: "A color (r, g, b, a from 0 to 1)", members: [p("r", "float"), p("g", "float"), p("b", "float"), p("a", "float"), sp("white", "Color"), sp("black", "Color"), sp("red", "Color"), sp("green", "Color"), sp("blue", "Color"), sp("yellow", "Color"), sp("cyan", "Color"), sp("magenta", "Color"), sp("gray", "Color"), sp("clear", "Color"), sm("Lerp", "Lerp(Color a, Color b, float t)", "Color")] },
  Application: { doc: "The running game", members: [sm("Quit", "Quit()"), sp("targetFrameRate", "int"), sp("isPlaying", "bool"), sp("platform", "RuntimePlatform"), sp("persistentDataPath", "string")] },
  SceneManager: { doc: "Loading scenes", ns: "UnityEngine.SceneManagement", members: [sm("LoadScene", "LoadScene(string sceneName)"), sm("LoadSceneAsync", "LoadSceneAsync(string sceneName)", "AsyncOperation"), sm("GetActiveScene", "GetActiveScene()", "Scene")] },
  PlayerPrefs: { doc: "Small saved values", members: [sm("SetInt", "SetInt(string key, int value)"), sm("GetInt", "GetInt(string key, int defaultValue = 0)", "int"), sm("SetFloat", "SetFloat(string key, float value)"), sm("GetFloat", "GetFloat(string key, float defaultValue = 0)", "float"), sm("SetString", "SetString(string key, string value)"), sm("GetString", "GetString(string key, string defaultValue = \"\")", "string"), sm("HasKey", "HasKey(string key)", "bool"), sm("Save", "Save()"), sm("DeleteKey", "DeleteKey(string key)")] },
  WaitForSeconds: { doc: "yield return new WaitForSeconds(seconds) in a coroutine", members: [] },
  KeyCode: { doc: "Keys", members: ["Space", "Return", "Escape", "LeftShift", "LeftControl", "Tab", "W", "A", "S", "D", "E", "Q", "R", "F", "UpArrow", "DownArrow", "LeftArrow", "RightArrow", "Mouse0", "Mouse1", "Alpha1", "Alpha2", "Alpha3"].map((k) => ({ name: k, kind: "const" as const, type: "KeyCode", static: true })) },
  ForceMode: { doc: "How a force is applied", members: ["Force", "Impulse", "Acceleration", "VelocityChange"].map((k) => ({ name: k, kind: "const" as const, type: "ForceMode", static: true })) },
  Space: { doc: "World or local", members: ["World", "Self"].map((k) => ({ name: k, kind: "const" as const, type: "Space", static: true })) },
  List: { doc: "A growing list: List<T>", ns: "System.Collections.Generic", members: [p("Count", "int"), m("Add", "Add(T item)"), m("Remove", "Remove(T item)", "bool"), m("RemoveAt", "RemoveAt(int index)"), m("Contains", "Contains(T item)", "bool"), m("Clear", "Clear()"), m("IndexOf", "IndexOf(T item)", "int"), m("Insert", "Insert(int index, T item)"), m("Sort", "Sort()")] },
  Dictionary: { doc: "Keys to values: Dictionary<TKey, TValue>", ns: "System.Collections.Generic", members: [p("Count", "int"), m("Add", "Add(TKey key, TValue value)"), m("ContainsKey", "ContainsKey(TKey key)", "bool"), m("TryGetValue", "TryGetValue(TKey key, out TValue value)", "bool"), m("Remove", "Remove(TKey key)", "bool"), m("Clear", "Clear()")] },
  IEnumerator: { doc: "A coroutine's type", ns: "System.Collections", members: [] },
  TextMeshProUGUI: { doc: "TextMeshPro text in a UI canvas", ns: "TMPro", members: [p("text", "string"), p("color", "Color"), p("fontSize", "float")] },
  Image: { doc: "A UI image", ns: "UnityEngine.UI", members: [p("sprite", "Sprite"), p("color", "Color"), p("fillAmount", "float")] },
  Button: { doc: "A UI button", ns: "UnityEngine.UI", members: [p("interactable", "bool"), p("onClick", "UnityEvent")] },
  Slider: { doc: "A UI slider", ns: "UnityEngine.UI", members: [p("value", "float"), p("minValue", "float"), p("maxValue", "float")] },
  string: { doc: "Text", members: [p("Length", "int"), m("Contains", "Contains(string value)", "bool"), m("StartsWith", "StartsWith(string value)", "bool"), m("Substring", "Substring(int startIndex, int length)", "string"), m("ToUpper", "ToUpper()", "string"), m("ToLower", "ToLower()", "string"), m("Trim", "Trim()", "string"), m("Split", "Split(char separator)", "string[]"), m("Replace", "Replace(string oldValue, string newValue)", "string"), sm("IsNullOrEmpty", "IsNullOrEmpty(string value)", "bool"), sm("Format", "Format(string format, params object[] args)", "string")] },
};

/** Unity's attributes (inside [ ]): the ones scripts use most. */
export const UNITY_ATTRIBUTES: Array<{ name: string; insert: string; doc: string }> = [
  { name: "SerializeField", insert: "SerializeField", doc: "Shows a private field in the Inspector and saves it" },
  { name: "HideInInspector", insert: "HideInInspector", doc: "Hides a public field from the Inspector" },
  { name: "Header", insert: 'Header("$1")', doc: "A bold title above the next fields in the Inspector" },
  { name: "Tooltip", insert: 'Tooltip("$1")', doc: "Text shown when the mouse is over the field" },
  { name: "Range", insert: "Range($1, $2)", doc: "A slider between two numbers" },
  { name: "Min", insert: "Min($1)", doc: "The smallest value allowed" },
  { name: "Space", insert: "Space", doc: "Empty space above the field in the Inspector" },
  { name: "TextArea", insert: "TextArea", doc: "A multi-line text box for a string" },
  { name: "Multiline", insert: "Multiline", doc: "A multi-line text box for a string" },
  { name: "ColorUsage", insert: "ColorUsage(true, true)", doc: "Color picker options (alpha, HDR)" },
  { name: "FormerlySerializedAs", insert: 'UnityEngine.Serialization.FormerlySerializedAs("$1")', doc: "Keeps the saved value after a rename" },
  { name: "RequireComponent", insert: "RequireComponent(typeof($1))", doc: "Adds the needed component with this script" },
  { name: "DisallowMultipleComponent", insert: "DisallowMultipleComponent", doc: "Only one of this script on an object" },
  { name: "ExecuteAlways", insert: "ExecuteAlways", doc: "Runs in the editor too, not only in Play Mode" },
  { name: "AddComponentMenu", insert: 'AddComponentMenu("$1")', doc: "Where the script shows in Add Component" },
  { name: "CreateAssetMenu", insert: 'CreateAssetMenu(fileName = "$1", menuName = "$2")', doc: "Makes a ScriptableObject creatable from the Assets menu" },
  { name: "ContextMenu", insert: 'ContextMenu("$1")', doc: "Runs a method from the component's ⋮ menu" },
  { name: "System.Serializable", insert: "System.Serializable", doc: "Lets a class or struct show and save inside the Inspector" },
  { name: "SerializeReference", insert: "SerializeReference", doc: "Saves a field by reference (interfaces, polymorphism)" },
];

/** Unity's messages: typing their name in a class writes the whole method. */
export const UNITY_EVENTS_SNIPPETS: Array<{ label: string; body: string; doc: string }> = [
  { label: "Awake", body: "void Awake()\n{\n\t$0\n}", doc: "Once, when the object is created (before Start)" },
  { label: "Start", body: "void Start()\n{\n\t$0\n}", doc: "Once, before the first frame" },
  { label: "Update", body: "void Update()\n{\n\t$0\n}", doc: "Every frame" },
  { label: "FixedUpdate", body: "void FixedUpdate()\n{\n\t$0\n}", doc: "Every physics step: move Rigidbodies here" },
  { label: "LateUpdate", body: "void LateUpdate()\n{\n\t$0\n}", doc: "Every frame after all Updates (cameras)" },
  { label: "OnEnable", body: "void OnEnable()\n{\n\t$0\n}", doc: "When the object or script turns on" },
  { label: "OnDisable", body: "void OnDisable()\n{\n\t$0\n}", doc: "When it turns off" },
  { label: "OnDestroy", body: "void OnDestroy()\n{\n\t$0\n}", doc: "When it is destroyed" },
  { label: "OnTriggerEnter", body: "void OnTriggerEnter(Collider other)\n{\n\tif (other.CompareTag(\"${1:Player}\"))\n\t{\n\t\t$0\n\t}\n}", doc: "Something entered this trigger (3D)" },
  { label: "OnTriggerExit", body: "void OnTriggerExit(Collider other)\n{\n\t$0\n}", doc: "Something left this trigger (3D)" },
  { label: "OnCollisionEnter", body: "void OnCollisionEnter(Collision collision)\n{\n\t$0\n}", doc: "This hit something (3D)" },
  { label: "OnTriggerEnter2D", body: "void OnTriggerEnter2D(Collider2D other)\n{\n\t$0\n}", doc: "Something entered this trigger (2D)" },
  { label: "OnCollisionEnter2D", body: "void OnCollisionEnter2D(Collision2D collision)\n{\n\t$0\n}", doc: "This hit something (2D)" },
  { label: "OnMouseDown", body: "void OnMouseDown()\n{\n\t$0\n}", doc: "The object was clicked (needs a collider)" },
  { label: "coroutine", body: "IEnumerator ${1:Routine}()\n{\n\tyield return new WaitForSeconds(${2:1f});\n\t$0\n}", doc: "Code that waits (start it with StartCoroutine)" },
  { label: "serialize", body: "[SerializeField] private ${1:float} ${2:speed} = ${3:5f};", doc: "A variable shown in the Inspector" },
  { label: "log", body: "Debug.Log($\"${1:value}: {${2:value}}\");", doc: "Debug.Log with a value" },
];

/** Namespaces of types that need a `using` (the quick fix for CS0246 adds it). */
export const NAMESPACE_OF: Record<string, string> = Object.fromEntries([
  ...Object.entries(UNITY_API).filter(([, v]) => v.ns).map(([k, v]) => [k, v.ns!]),
  ["Text", "UnityEngine.UI"], ["Toggle", "UnityEngine.UI"], ["InputField", "UnityEngine.UI"], ["TMP_Text", "TMPro"], ["TMP_InputField", "TMPro"], ["Scene", "UnityEngine.SceneManagement"], ["HashSet", "System.Collections.Generic"], ["Queue", "System.Collections.Generic"], ["Stack", "System.Collections.Generic"], ["Action", "System"], ["Func", "System"], ["UnityEvent", "UnityEngine.Events"], ["NavMeshAgent", "UnityEngine.AI"], ["Linq", "System.Linq"],
]);
