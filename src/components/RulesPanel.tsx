import { createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { api, errText, type Replacement, type Rules, type TextRule, type TextRuleLibrary, type TextRuleProfile } from "../api";
import { ask } from "../host";
import { Modal } from "./common";

type RulesValidator = (rules: Rules) => Promise<void>;

export function RulesPanel(props: {
  rules: Rules;
  onChange: (r: Rules) => void;
  validate?: RulesValidator;
  profilePath?: string;
  profileRef?: { id: string; revision: number } | null;
  onProfileChange?: (ref: { id: string; revision: number } | null) => void;
  children?: JSX.Element;
}) {
  const set = <K extends keyof Rules>(k: K, v: Rules[K]) => props.onChange({ ...props.rules, [k]: v });
  const [adding, setAdding] = createSignal(false);
  const [newRuleType, setNewRuleType] = createSignal<TextRule["type"] | null>(null);
  const [editingRule, setEditingRule] = createSignal<number | null>(null);
  const [library, setLibrary] = createSignal<TextRuleLibrary | null>(null);
  const [profileError, setProfileError] = createSignal("");
  const [selectedProfile, setSelectedProfile] = createSignal(props.profileRef?.id ?? "");
  const [savingProfileName, setSavingProfileName] = createSignal(false);
  const [profileName, setProfileName] = createSignal("");
  const reps = () => props.rules.replacements ?? [];
  const textRules = () => props.rules.textRules ?? [];
  const selected = () => library()?.profiles.find((profile) => profile.id === selectedProfile());
  const linkedProfile = () => props.profileRef && library()?.profiles.find((profile) => profile.id === props.profileRef!.id);
  const hasNewerProfile = () => !!props.profileRef && (linkedProfile()?.revision ?? 0) > props.profileRef.revision;
  const cb = (k: keyof Rules, label: string) => (
    <label>
      <input type="checkbox" checked={props.rules[k] as boolean} onChange={(e) => set(k, e.currentTarget.checked as never)} /> {label}
    </label>
  );
  const closeRuleDialog = () => {
    setNewRuleType(null);
    setEditingRule(null);
  };
  async function refreshProfiles() {
    try {
      const current = await api.loadTextRuleProfiles(props.profilePath);
      setLibrary(current);
      setProfileError("");
      if (props.profileRef && current.profiles.some((profile) => profile.id === props.profileRef!.id)) {
        setSelectedProfile(props.profileRef.id);
      } else if (!selectedProfile() && current.profiles.length) {
        setSelectedProfile(current.profiles[0]!.id);
      }
    } catch (error) {
      setProfileError(errText(error));
    }
  }
  onMount(() => {
    void refreshProfiles();
    const refresh = () => void refreshProfiles();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 15000);
    onCleanup(() => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    });
  });
  async function applyProfile(profile: TextRuleProfile) {
    if (JSON.stringify(textRules()) !== JSON.stringify(profile.rules)
      && !(await ask(`Replace this session's text rules with profile "${profile.name}"? Session-specific changes will be replaced.`, { kind: "warning" }))) return;
    setSelectedProfile(profile.id);
    props.onChange({ ...props.rules, textRules: profile.rules.map((rule) => ({ ...rule })) });
    props.onProfileChange?.({ id: profile.id, revision: profile.revision });
  }
  async function saveProfile() {
    const name = profileName().trim();
    if (!name || !library()) return;
    const profile: TextRuleProfile = { id: crypto.randomUUID(), name, revision: 0, rules: textRules().map((rule) => ({ ...rule })) };
    try {
      const updated = await api.saveTextRuleProfile(props.profilePath, library()!.revision, profile);
      setLibrary(updated);
      setSelectedProfile(profile.id);
      props.onProfileChange?.({ id: profile.id, revision: updated.profiles.find((item) => item.id === profile.id)!.revision });
      setSavingProfileName(false);
      setProfileName("");
      setProfileError("");
    } catch (error) {
      setProfileError(errText(error));
    }
  }
  async function updateProfile() {
    const profile = linkedProfile();
    const currentLibrary = library();
    if (!profile || !currentLibrary || !(await ask(`Update profile "${profile.name}" from this session's rules? Other sessions keep their saved snapshot.`, { kind: "warning" }))) return;
    try {
      const saved = await api.saveTextRuleProfile(props.profilePath, currentLibrary.revision, { ...profile, rules: textRules().map((rule) => ({ ...rule })) });
      setLibrary(saved);
      const revision = saved.profiles.find((item) => item.id === profile.id)!.revision;
      props.onProfileChange?.({ id: profile.id, revision });
      setProfileError("");
    } catch (error) {
      setProfileError(errText(error));
    }
  }
  async function deleteProfile() {
    const profile = selected();
    const currentLibrary = library();
    if (!profile || !currentLibrary || !(await ask(`Delete profile "${profile.name}"? Existing sessions keep their saved rules.`, { kind: "warning" }))) return;
    try {
      const updated = await api.deleteTextRuleProfile(props.profilePath, currentLibrary.revision, profile.id);
      setLibrary(updated);
      setSelectedProfile(updated.profiles[0]?.id ?? "");
      if (props.profileRef?.id === profile.id) props.onProfileChange?.(null);
      setProfileError("");
    } catch (error) {
      setProfileError(errText(error));
    }
  }
  const saveTextRule = (rule: TextRule) => {
    const index = editingRule();
    const next = [...textRules()];
    if (index === null) next.push(rule);
    else next[index] = rule;
    set("textRules", next);
    closeRuleDialog();
  };
  return (
    <div class="panel rules">
      <strong>Unimportant differences:</strong>
      {cb("ignoreLeadingWs", "Leading whitespace")}
      {cb("ignoreTrailingWs", "Trailing whitespace")}
      {cb("ignoreEmbeddedWs", "Embedded whitespace")}
      {cb("ignoreCase", "Character case")}
      <label title="When checked, lines present on only one side are always important differences">
        <input type="checkbox" checked={!props.rules.ignoreBlankLines} onChange={(e) => set("ignoreBlankLines", !e.currentTarget.checked)} /> Orphan lines always important
      </label>
      <label>
        Alignment:{" "}
        <select value={props.rules.algorithm} onChange={(e) => set("algorithm", e.currentTarget.value as Rules["algorithm"])}>
          <option value="standard">Standard</option>
          <option value="none">Unaligned</option>
          <option value="myers">Myers O(ND)</option>
          <option value="patience">Patience Diff</option>
        </select>
      </label>
      <Show when={props.rules.algorithm === "standard"}>
        <label title="How many lines ahead to search for matching runs (default 2000)">
          Skew tolerance:{" "}
          <input
            type="number"
            class="num"
            min={1}
            max={100000}
            value={props.rules.skewTolerance ?? 2000}
            onChange={(e) => set("skewTolerance", Math.max(1, Math.round(Number(e.currentTarget.value)) || 2000))}
          />{" "}
          lines
        </label>
      </Show>
      <Show when={props.rules.algorithm === "standard" || props.rules.algorithm === "patience"}>
        <label title="Pair remaining differing lines by how similar their characters are">
          <input type="checkbox" checked={props.rules.useCloseness ?? true} onChange={(e) => set("useCloseness", e.currentTarget.checked)} /> Closeness matching
        </label>
      </Show>
      <Show when={props.rules.algorithm !== "none"}>
        <label title="Show differing lines as orphans instead of pairing them">
          <input type="checkbox" checked={!!props.rules.neverAlignDiffs} onChange={(e) => set("neverAlignDiffs", e.currentTarget.checked)} /> Never align differences
        </label>
      </Show>
      {props.children}
      <div class="rep-list">
        <strong>Reusable profiles:</strong>
        <Show when={library()?.shared === false}>
          <div class="muted small">Profiles are stored in this VS Code extension's local state; automatic sharing with the desktop app is unavailable on this host.</div>
        </Show>
        <label class="opt-row">
          <span class="opt-label">Profile:</span>
          <select value={selectedProfile()} onChange={(event) => setSelectedProfile(event.currentTarget.value)} disabled={!library()?.profiles.length}>
            <option value="">Select a profile</option>
            <For each={library()?.profiles ?? []}>{(profile) => <option value={profile.id}>{profile.name}</option>}</For>
          </select>
          <button class="link" onClick={() => void refreshProfiles()}>Refresh</button>
        </label>
        <div class="rule-add-actions">
          <button class="link" disabled={!selected()} onClick={() => selected() && void applyProfile(selected()!)}>Apply Profile</button>
          <button class="link" disabled={!library()} onClick={() => setSavingProfileName(true)}>Save as Profile…</button>
          <button class="link" disabled={!props.profileRef || !linkedProfile()} onClick={() => void updateProfile()}>Update Profile</button>
          <button class="link" disabled={!selected()} onClick={() => void deleteProfile()}>Delete Profile</button>
        </div>
        <Show when={hasNewerProfile()}>
          <div class="profile-update" role="status">
            Profile "{linkedProfile()?.name}" has a newer revision. This session remains unchanged until updated.
            <button class="link" onClick={() => linkedProfile() && void applyProfile(linkedProfile()!)}>Update from Profile</button>
          </div>
        </Show>
        <Show when={!!props.profileRef && !!library() && !linkedProfile()}>
          <div class="profile-update" role="status">The linked profile is no longer available. This session keeps its saved text rules.</div>
        </Show>
        <Show when={profileError()}><div class="err-text" role="alert">{profileError()}</div></Show>
      </div>
      <div class="rep-list">
        <strong>Replacements:</strong>
        <For each={reps()} fallback={<span class="muted">none</span>}>
          {(r, i) => (
            <span class="rep-chip" title={r.regex ? "Regular expression" : "Literal text"}>
              <code>{r.from}</code> → <code>{r.to}</code>
              {r.regex ? <em> (regex)</em> : null}
              <button class="icon-btn" title="Remove replacement" onClick={() => set("replacements", reps().filter((_, j) => j !== i()))}>
                ✕
              </button>
            </span>
          )}
        </For>
        <button class="link" onClick={() => setAdding(true)}>Add…</button>
      </div>
      <div class="rep-list">
        <strong>Environment and section rules:</strong>
        <For each={textRules()} fallback={<span class="muted">none</span>}>
          {(rule, i) => (
            <span class="rep-chip">
              <label>
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  aria-label={`Enable ${rule.name}`}
                  onChange={(e) => set("textRules", textRules().map((item, index) => index === i() ? { ...item, enabled: e.currentTarget.checked } : item))}
                />
                <strong>{rule.name}</strong> <em>({rule.type === "tokens" ? rule.mode : rule.type})</em>
              </label>
              <button class="icon-btn" title="Edit rule" onClick={() => setEditingRule(i())}>Edit</button>
              <button class="icon-btn" title="Remove rule" onClick={() => set("textRules", textRules().filter((_, j) => j !== i()))}>✕</button>
            </span>
          )}
        </For>
        <div class="rule-add-actions">
          <button class="link" onClick={() => setNewRuleType("tokens")}>Add token equivalence…</button>
          <button class="link" onClick={() => setNewRuleType("regex")}>Add regex span…</button>
          <button class="link" onClick={() => setNewRuleType("lines")}>Ignore matching lines…</button>
          <button class="link" onClick={() => setNewRuleType("blocks")}>Ignore delimited block…</button>
        </div>
      </div>
      <Show when={adding()}>
        <ReplacementDialog
          rules={props.rules}
          validate={props.validate}
          onClose={() => setAdding(false)}
          onOk={(replacement) => {
            setAdding(false);
            set("replacements", [...reps(), replacement]);
          }}
        />
      </Show>
      <Show when={savingProfileName()}>
        <Modal title="Save Text-Rule Profile" onClose={() => setSavingProfileName(false)}>
          <form class="rep-form" onSubmit={(event) => { event.preventDefault(); void saveProfile(); }}>
            <label class="opt-row">
              <span class="opt-label">Name:</span>
              <input value={profileName()} onInput={(event) => setProfileName(event.currentTarget.value)} maxlength={128} autofocus />
            </label>
            <Show when={profileError()}><div class="err-text" role="alert">{profileError()}</div></Show>
            <div class="modal-actions">
              <button type="button" onClick={() => setSavingProfileName(false)}>Cancel</button>
              <button type="submit" class="primary" disabled={!profileName().trim() || !library()}>Save Profile</button>
            </div>
          </form>
        </Modal>
      </Show>
      <Show when={newRuleType() !== null || editingRule() !== null}>
        <TextRuleDialog
          initial={editingRule() === null ? undefined : textRules()[editingRule()!]}
          type={newRuleType() ?? textRules()[editingRule()!]!.type}
          rules={props.rules}
          validate={props.validate}
          onClose={closeRuleDialog}
          onOk={saveTextRule}
        />
      </Show>
    </div>
  );
}

function TextRuleDialog(props: {
  initial?: TextRule;
  type: TextRule["type"];
  rules: Rules;
  validate?: RulesValidator;
  onClose: () => void;
  onOk: (rule: TextRule) => void;
}) {
  const initial = props.initial;
  const [name, setName] = createSignal(initial?.name ?? "");
  const [tokens, setTokens] = createSignal(initial?.type === "tokens" ? initial.values.join("\n") : "");
  const [mode, setMode] = createSignal<"wholeToken" | "substring">(initial?.type === "tokens" ? initial.mode : "wholeToken");
  const [pattern, setPattern] = createSignal(initial && initial.type !== "tokens" && initial.type !== "blocks" ? initial.pattern : "");
  const [startPattern, setStartPattern] = createSignal(initial?.type === "blocks" ? initial.startPattern : "");
  const [endPattern, setEndPattern] = createSignal(initial?.type === "blocks" ? initial.endPattern : "");
  const [ignoreCase, setIgnoreCase] = createSignal(initial?.ignoreCase ?? false);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const typeName = () => props.type === "tokens" ? "Token equivalence" : props.type === "regex" ? "Regex span" : props.type === "lines" ? "Matching lines" : "Delimited block";

  function value(): TextRule {
    const base = { id: initial?.id ?? crypto.randomUUID(), name: name().trim(), enabled: initial?.enabled ?? true };
    if (props.type === "tokens") return { ...base, type: "tokens", values: tokens().split(/\r\n|\n|\r/).filter(Boolean), mode: mode(), ignoreCase: ignoreCase() };
    if (props.type === "regex") return { ...base, type: "regex", pattern: pattern(), ignoreCase: ignoreCase() };
    if (props.type === "lines") return { ...base, type: "lines", pattern: pattern(), ignoreCase: ignoreCase() };
    return { ...base, type: "blocks", startPattern: startPattern(), endPattern: endPattern(), ignoreCase: ignoreCase() };
  }

  async function submit() {
    const rule = value();
    if (!rule.name) {
      setError("Enter a name for this rule.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const current = props.rules.textRules ?? [];
      const next = initial ? current.map((item) => item.id === initial.id ? rule : item) : [...current, rule];
      await props.validate?.({ ...props.rules, textRules: next });
      props.onOk(rule);
    } catch (validationError) {
      setError(validationError instanceof Error ? validationError.message : String(validationError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={initial ? `Edit ${typeName()}` : `Add ${typeName()}`} onClose={props.onClose}>
      <form class="rep-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <label class="opt-row">
          <span class="opt-label">Name:</span>
          <input value={name()} onInput={(event) => setName(event.currentTarget.value)} maxlength={128} autofocus />
        </label>
        <Show when={props.type === "tokens"}>
          <label class="opt-row">
            <span class="opt-label">Equivalent tokens:</span>
            <textarea rows={4} value={tokens()} onInput={(event) => setTokens(event.currentTarget.value)} placeholder={"DEV\nQAT01"} />
          </label>
          <label class="opt-row">
            <span class="opt-label">Matching:</span>
            <select value={mode()} onChange={(event) => setMode(event.currentTarget.value as "wholeToken" | "substring")}>
              <option value="wholeToken">Whole token (default)</option>
              <option value="substring">Substring</option>
            </select>
          </label>
        </Show>
        <Show when={props.type === "regex" || props.type === "lines"}>
          <label class="opt-row">
            <span class="opt-label">Rust regex:</span>
            <input value={pattern()} onInput={(event) => setPattern(event.currentTarget.value)} spellcheck={false} />
          </label>
          <p class="muted">{props.type === "regex" ? "Matched spans are equivalent; other text on each line remains significant." : "A matching line is unimportant, including when it exists on only one side."}</p>
        </Show>
        <Show when={props.type === "blocks"}>
          <label class="opt-row">
            <span class="opt-label">Start-line regex:</span>
            <input value={startPattern()} onInput={(event) => setStartPattern(event.currentTarget.value)} spellcheck={false} />
          </label>
          <label class="opt-row">
            <span class="opt-label">End-line regex:</span>
            <input value={endPattern()} onInput={(event) => setEndPattern(event.currentTarget.value)} spellcheck={false} />
          </label>
          <p class="muted">Both marker lines are included. Blocks cannot nest; an unmatched start is an error.</p>
        </Show>
        <label class="opt-check">
          <input type="checkbox" checked={ignoreCase()} onChange={(event) => setIgnoreCase(event.currentTarget.checked)} /> Ignore case for this rule
        </label>
        <Show when={error()}><div class="err-text" role="alert">{error()}</div></Show>
        <div class="modal-actions">
          <button type="button" onClick={props.onClose}>Cancel</button>
          <button type="submit" class="primary" disabled={busy()}>{busy() ? "Checking…" : "Save rule"}</button>
        </div>
      </form>
    </Modal>
  );
}

/** "Replacement…": matching text is normalized before the shared engine compares each side. */
export function ReplacementDialog(props: {
  initial?: Replacement;
  rules: Rules;
  validate?: RulesValidator;
  onClose: () => void;
  onOk: (r: Replacement) => void;
}) {
  const [from, setFrom] = createSignal(props.initial?.from ?? "");
  const [to, setTo] = createSignal(props.initial?.to ?? "");
  const [regex, setRegex] = createSignal(!!props.initial?.regex);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const invalid = () => from() ? "" : "Enter the text to replace.";
  async function submit() {
    if (invalid()) return;
    const replacement = { from: from(), to: to(), regex: regex() };
    const replacements = [...(props.rules.replacements ?? []), replacement];
    setError("");
    setBusy(true);
    try {
      await props.validate?.({ ...props.rules, replacements });
      props.onOk(replacement);
    } catch (validationError) {
      setError(validationError instanceof Error ? validationError.message : String(validationError));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Replacement" onClose={props.onClose}>
      <form class="rep-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <label class="opt-row">
          <span class="opt-label">Text:</span>
          <input value={from()} onInput={(event) => setFrom(event.currentTarget.value)} spellcheck={false} ref={(el) => setTimeout(() => el.select())} />
        </label>
        <label class="opt-row">
          <span class="opt-label">Replace with:</span>
          <input value={to()} onInput={(event) => setTo(event.currentTarget.value)} spellcheck={false} />
        </label>
        <label class="opt-check">
          <input type="checkbox" checked={regex()} onChange={(event) => setRegex(event.currentTarget.checked)} /> Regular expression
        </label>
        <p class="muted">Differences where the left and right text only differ by this replacement are treated as unimportant. Regex validation uses the shared Rust engine.</p>
        <Show when={invalid() || error()}><div class="err-text" role="alert">{invalid() || error()}</div></Show>
        <div class="modal-actions">
          <button type="button" onClick={props.onClose}>Cancel</button>
          <button type="submit" class="primary" disabled={busy() || !!invalid()}>{busy() ? "Checking…" : "OK"}</button>
        </div>
      </form>
    </Modal>
  );
}
