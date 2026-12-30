import { useState } from "react";
import { api, errorText } from "../api";
import type { ProfileSummary } from "../types";
import { ErrorBox, formatTime, Notice, Section, useAsync } from "../ui";

export function ProfilesPage() {
  const profiles = useAsync<{ profiles: ProfileSummary[] }>(() => api("/profiles"), []);
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [browser, setBrowser] = useState("chromium");
  const [visible, setVisible] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "warn" | "info"; text: string } | null>(null);

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("create");
    setMessage(null);
    try {
      const profile = await api<ProfileSummary>("/profiles", {
        method: "POST",
        body: {
          name: name.trim(),
          display_name: displayName.trim() || undefined,
          description: description.trim() || undefined,
          browser,
        },
      });
      setMessage({ tone: "success", text: `Profile "${profile.name}" created.` });
      setName("");
      setDisplayName("");
      setDescription("");
      profiles.reload();
    } catch (error) {
      setMessage({ tone: "warn", text: `Create failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const open = async (profileName: string) => {
    setBusy(`open:${profileName}`);
    setMessage(null);
    try {
      const result = await api<{ sessionId: string }>(`/profiles/${encodeURIComponent(profileName)}/open`, {
        method: "POST",
        body: { headless: !visible },
      });
      setMessage({
        tone: "info",
        text: visible
          ? `Opened profile "${profileName}" in a visible browser window (session ${result.sessionId}). Sign in manually there — never share passwords or OTPs in chat. Close the profile when finished so its local data is saved.`
          : `Opened profile "${profileName}" headless (session ${result.sessionId}). Use this for read-only reuse of an existing signed-in session.`,
      });
      profiles.reload();
    } catch (error) {
      setMessage({ tone: "warn", text: `Open failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const close = async (profileName: string) => {
    setBusy(`close:${profileName}`);
    setMessage(null);
    try {
      await api(`/profiles/${encodeURIComponent(profileName)}/close`, { method: "POST" });
      setMessage({ tone: "success", text: `Closed profile "${profileName}". Its persistent data is kept.` });
      profiles.reload();
    } catch (error) {
      setMessage({ tone: "warn", text: `Close failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (profileName: string) => {
    const first = window.confirm(
      `Permanently delete profile "${profileName}"?\n\nThis removes its isolated browser data (cookies, local storage) from disk and cannot be undone.`,
    );
    if (!first) return;
    const typed = window.prompt(`Type the profile name "${profileName}" to confirm permanent deletion:`);
    if (typed !== profileName) {
      setMessage({ tone: "info", text: "Deletion cancelled — the name did not match." });
      return;
    }
    setBusy(`delete:${profileName}`);
    setMessage(null);
    try {
      await api(`/profiles/${encodeURIComponent(profileName)}?confirm=true`, { method: "DELETE" });
      setMessage({ tone: "success", text: `Profile "${profileName}" deleted.` });
      profiles.reload();
    } catch (error) {
      setMessage({ tone: "warn", text: `Delete failed — ${errorText(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const list = profiles.data?.profiles ?? [];
  return (
    <div className="stack">
      <ErrorBox error={profiles.error} />
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <Notice tone="info">
        Profiles are persistent, isolated browser directories for manual sign-in. TRT WebPilot never asks for
        website passwords, OTPs or cookies in chat, never stores credentials in its database, and never writes
        them to logs. Sign in yourself in the visible window, then reuse the signed-in profile for read-only
        tasks by passing <code>profile: "&lt;name&gt;"</code> to an agent task (its session id is{" "}
        <code>profile:&lt;name&gt;</code>).
      </Notice>

      <Section
        title="Create a profile"
        subtitle="Names use letters, digits, hyphens or underscores (1–41 characters)."
      >
        <form className="form-grid" onSubmit={create}>
          <label>
            Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="work-account"
              maxLength={41}
              required
            />
          </label>
          <label>
            Display name (optional)
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Work account"
              maxLength={120}
            />
          </label>
          <label>
            Browser
            <select value={browser} onChange={(e) => setBrowser(e.target.value)}>
              <option value="chromium">Chromium</option>
              <option value="firefox">Firefox (must be installed)</option>
              <option value="webkit">WebKit (must be installed)</option>
            </select>
          </label>
          <label>
            Description (optional)
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What this profile is used for"
              maxLength={500}
            />
          </label>
          <label className="checkbox-label">
            <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} />
            Open profiles in a visible window (needed for manual sign-in)
          </label>
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy === "create" || !name.trim()}>
              {busy === "create" ? "Creating…" : "Create profile"}
            </button>
            <button type="button" className="btn" onClick={profiles.reload}>
              Refresh
            </button>
          </div>
        </form>
      </Section>

      <Section title={`Profiles (${list.length})`}>
        {list.length === 0 ? (
          <div className="muted">No profiles yet. Create one above to sign in to a site manually.</div>
        ) : (
          <div className="stack">
            {list.map((profile) => (
              <div key={profile.name} className="item-card">
                <div className="row between wrap gap">
                  <div>
                    <div className="row gap wrap">
                      <strong>{profile.displayName || profile.name}</strong>
                      <span className="mono muted small">{profile.name}</span>
                      <span className="badge">{profile.browser}</span>
                      {profile.open ? (
                        <span className="badge badge-completed">open</span>
                      ) : (
                        <span className="badge">closed</span>
                      )}
                    </div>
                    {profile.description ? <div className="small">{profile.description}</div> : null}
                    <div className="muted small">
                      Session <span className="mono">{profile.sessionId}</span> · Created{" "}
                      {formatTime(profile.createdAt)} · Last used {formatTime(profile.lastUsedAt)}
                    </div>
                    <div className="muted small mono wrap-cell">Directory: {profile.directory}</div>
                  </div>
                  <div className="row gap wrap">
                    {profile.open ? (
                      <button
                        type="button"
                        className="btn"
                        disabled={busy === `close:${profile.name}`}
                        onClick={() => void close(profile.name)}
                      >
                        {busy === `close:${profile.name}` ? "Closing…" : "Close profile"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy === `open:${profile.name}`}
                        onClick={() => void open(profile.name)}
                      >
                        {busy === `open:${profile.name}`
                          ? "Opening…"
                          : visible
                            ? "Open visible window"
                            : "Open headless"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={profile.open || busy === `delete:${profile.name}`}
                      title={
                        profile.open
                          ? "Close the profile before deleting it"
                          : "Permanently delete this profile"
                      }
                      onClick={() => void remove(profile.name)}
                    >
                      {busy === `delete:${profile.name}` ? "Deleting…" : "Delete"}
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
