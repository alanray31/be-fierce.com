(() => {
  "use strict";

  const root = document.getElementById("portal");
  const message = document.getElementById("message");
  const signedOut = document.getElementById("signed-out");
  const dashboard = document.getElementById("dashboard");
  const view = document.getElementById("view");
  const loginButton = document.getElementById("login");
  const logoutButton = document.getElementById("logout");
  const identity = document.getElementById("identity");
  const cognitoDomain = root.dataset.cognitoDomain;
  const clientId = root.dataset.clientId;
  const portalUrl = root.dataset.portalUrl;
  let accessToken = null;
  let refreshToken = null;

  function base64Url(bytes) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }

  function randomString() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return base64Url(bytes);
  }

  async function digest(value) {
    return base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  }

  function oauthUrl(path, values) {
    const url = new URL(path, `https://${cognitoDomain}`);
    Object.entries(values).forEach(([key, value]) => url.searchParams.set(key, value));
    return url.toString();
  }

  async function beginLogin() {
    const verifier = randomString();
    const state = randomString();
    sessionStorage.setItem("portal_pkce", verifier);
    sessionStorage.setItem("portal_state", state);
    location.assign(oauthUrl("/oauth2/authorize", {
      client_id: clientId,
      response_type: "code",
      scope: "openid email",
      redirect_uri: portalUrl + "/auth/callback",
      code_challenge_method: "S256",
      code_challenge: await digest(verifier),
      state,
    }));
  }

  async function finishLogin() {
    const params = new URLSearchParams(location.search);
    if (params.has("error")) {
      history.replaceState(null, "", "/");
      throw new Error("Sign-in was not completed. Please try again.");
    }
    const code = params.get("code");
    if (!code) return false;
    const verifier = sessionStorage.getItem("portal_pkce");
    const expectedState = sessionStorage.getItem("portal_state");
    const receivedState = params.get("state");
    sessionStorage.removeItem("portal_pkce");
    sessionStorage.removeItem("portal_state");
    history.replaceState(null, "", "/");
    if (!verifier || !expectedState || !receivedState || expectedState !== receivedState) {
      throw new Error("The sign-in response could not be verified. Please sign in again.");
    }

    const response = await fetch(`https://${cognitoDomain}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        redirect_uri: portalUrl + "/auth/callback",
        code_verifier: verifier,
      }),
    });
    if (!response.ok) throw new Error("Sign-in failed. Please try again.");
    const tokens = await response.json();
    if (typeof tokens.access_token !== "string" || typeof tokens.refresh_token !== "string") {
      throw new Error("Sign-in did not return the required credentials.");
    }
    accessToken = tokens.access_token;
    refreshToken = tokens.refresh_token;
    return true;
  }

  async function api(path) {
    const response = await fetch(path, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    if (response.status === 401 || response.status === 403) {
      await clearSession(false);
      throw new Error("Your session has expired or does not have professor access.");
    }
    if (!response.ok) throw new Error("The requested project information is unavailable.");
    return response.json();
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function renderProjects(data) {
    view.replaceChildren();
    view.append(element("h2", "Project overview"));
    view.append(element("p", `Signed in as ${data.signedInAs}`));
    view.append(element("p", `AWS account: ${data.accountId} · Region: ${data.region}`));
    const list = element("ul", undefined, "project-list");
    data.projects.forEach((project) => {
      const item = element("li");
      item.append(element("h3", project.name));
      item.append(element("p", project.description));
      item.append(element("p", project.status));
      list.append(item);
    });
    view.append(list);
    view.append(element("h3", "AWS access boundary"));
    view.append(element("p", data.infrastructure.access));
    view.append(element("p", `Reviewed services: ${data.infrastructure.services.join(", ")}`));
    view.append(element("h3", "Academic evidence"));
    data.academicEvidence.forEach((item) => view.append(element("p", item)));
  }

  async function renderFiles() {
    view.replaceChildren(element("h2", "Read-only source browser"));
    view.append(element("p", "Files come from pinned public repository revisions and are displayed as escaped text."));
    const files = await api("/api/files");
    const select = element("select");
    select.setAttribute("aria-label", "Select source file");
    const placeholder = element("option", "Choose a source file");
    placeholder.value = "";
    select.append(placeholder);
    files.forEach((file) => {
      const option = element("option", `${file.project} · ${file.path} (${file.language})`);
      option.value = file.id;
      select.append(option);
    });
    const controls = element("div", undefined, "file-controls");
    controls.append(select);
    const open = element("button", "View source");
    open.type = "button";
    controls.append(open);
    view.append(controls);
    const metadata = element("p");
    const code = element("pre");
    const contents = element("code");
    code.append(contents);
    view.append(metadata, code);
    open.addEventListener("click", async () => {
      contents.textContent = "Loading approved source…";
      try {
        const source = await api(`/api/source?id=${encodeURIComponent(select.value)}`);
        contents.textContent = source.contents;
        metadata.textContent = `${source.source.path} · ${source.source.revision}`;
      } catch (error) {
        contents.textContent = error.message;
      }
    });
  }

  async function renderHealth() {
    view.replaceChildren(element("h2", "Operational health"));
    const data = await api("/api/health");
    view.append(element("p", `Checked at ${data.checkedAt}.`));
    data.checks.forEach((check) => {
      const row = element("p", `${check.site}: ${check.available ? "available" : "unavailable"} (HTTP ${check.status || "no response"})`, "status");
      row.dataset.ok = String(check.available);
      view.append(row);
    });
    view.append(element("p", data.metrics));
  }

  async function showDashboard() {
    signedOut.hidden = true;
    dashboard.hidden = false;
    loginButton.hidden = true;
    logoutButton.hidden = false;
    const projects = await api("/api/projects");
    identity.textContent = projects.signedInAs;
    renderProjects(projects);
  }

  async function clearSession(revoke = true) {
    const token = refreshToken;
    accessToken = null;
    refreshToken = null;
    dashboard.hidden = true;
    signedOut.hidden = false;
    loginButton.hidden = false;
    logoutButton.hidden = true;
    identity.textContent = "";
    if (revoke && token) {
      try {
        const response = await fetch(`https://${cognitoDomain}/oauth2/revoke`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token, client_id: clientId }),
        });
        if (!response.ok) message.textContent = "Signed out locally; token revocation was not confirmed.";
      } catch {
        message.textContent = "Signed out locally; token revocation could not be confirmed.";
      }
    }
    if (revoke) location.assign(oauthUrl("/logout", {
      client_id: clientId,
      logout_uri: portalUrl + "/",
    }));
  }

  loginButton.addEventListener("click", () => beginLogin().catch((error) => {
    message.textContent = error.message;
  }));
  logoutButton.addEventListener("click", () => clearSession());
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", async () => {
      document.querySelectorAll("[data-view]").forEach((tab) => tab.removeAttribute("aria-current"));
      button.setAttribute("aria-current", "page");
      try {
        if (button.dataset.view === "projects") renderProjects(await api("/api/projects"));
        if (button.dataset.view === "files") await renderFiles();
        if (button.dataset.view === "health") await renderHealth();
      } catch (error) {
        view.replaceChildren(element("p", error.message));
      }
    });
  });

  finishLogin()
    .then((signedIn) => signedIn ? showDashboard() : undefined)
    .catch((error) => {
      message.textContent = error.message;
      history.replaceState(null, "", "/");
    });
})();
