import { describe, it, expect, afterEach } from "vitest";
import {
  adminCredentials,
  firebaseClientConfig,
  firebaseProjectId,
  selectedProject,
  CLIENT_EMAIL_VAR,
  PRIVATE_KEY_VAR,
  PROJECT_SWITCH_VAR,
} from "../lib/firebase-env";

// The project is operator-calling unless NEXT_PUBLIC_OPERATOR_WEB_PROJECT is
// exactly "dev" outside a production build (local testing with the app's dev
// project). The old selectors stay inert; credentials come from two variables.

const CREDENTIAL_VARS = [CLIENT_EMAIL_VAR, PRIVATE_KEY_VAR];

afterEach(() => {
  for (const key of CREDENTIAL_VARS) delete process.env[key];
  delete process.env[PROJECT_SWITCH_VAR];
});

describe("client config", () => {
  it("is operator-calling and nothing else", () => {
    expect(firebaseProjectId()).toBe("operator-calling");
  });

  it.each(["prod", "dev"])("is internally consistent - every field names the same project (%s)", (which) => {
    if (which === "dev") process.env[PROJECT_SWITCH_VAR] = "dev";
    const cfg = firebaseClientConfig();
    const projectId = cfg.projectId;
    expect(cfg.authDomain).toBe(`${projectId}.firebaseapp.com`);
    expect(cfg.storageBucket).toBe(`${projectId}.firebasestorage.app`);
    // appId embeds the sender id: 1:<messagingSenderId>:web:<hash>
    expect(cfg.appId.startsWith(`1:${cfg.messagingSenderId}:web:`)).toBe(true);
    expect(cfg.apiKey).toBeTruthy();
  });

  it("cannot be steered by the old variables", () => {
    // The variables that used to select a project are inert. Only the one
    // explicit switch (below) chooses another project.
    process.env.NEXT_PUBLIC_FIREBASE_ENV = "dev";
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "some-other-project";
    try {
      expect(firebaseProjectId()).toBe("operator-calling");
      expect(firebaseClientConfig().apiKey).not.toBe("");
    } finally {
      delete process.env.NEXT_PUBLIC_FIREBASE_ENV;
      delete process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
    }
  });
});

describe("explicit dev switch", () => {
  it("unset or prod is operator-calling", () => {
    expect(selectedProject(undefined, "development")).toBe("prod");
    expect(selectedProject("", "development")).toBe("prod");
    expect(selectedProject("prod", "production")).toBe("prod");
  });

  it("dev selects the app's dev project outside production builds", () => {
    expect(selectedProject("dev", "development")).toBe("dev");
    expect(selectedProject("dev", "test")).toBe("dev");
    process.env[PROJECT_SWITCH_VAR] = "dev";
    expect(firebaseProjectId()).toBe("webrtc-clone-dc88c");
  });

  it("allows dev on a Vercel preview, never on Vercel production", () => {
    expect(selectedProject("dev", "production", "preview")).toBe("dev");
    expect(() => selectedProject("dev", "production", "production")).toThrow(/production uses operator-calling/);
    expect(() => selectedProject("dev", "development", "production")).toThrow(/production uses operator-calling/);
    expect(selectedProject(undefined, "production", "preview")).toBe("prod");
  });

  it("refuses dev in a production build", () => {
    expect(() => selectedProject("dev", "production")).toThrow(/production uses operator-calling/);
  });

  it("refuses anything else instead of falling back", () => {
    expect(() => selectedProject("staging", "development")).toThrow(/not a project/);
    expect(() => selectedProject("DEV", "development")).toThrow(/not a project/);
  });
});

describe("admin credentials", () => {
  it("reads exactly the two unsuffixed variables", () => {
    process.env[CLIENT_EMAIL_VAR] = "sa@operator-calling.iam.gserviceaccount.com";
    process.env[PRIVATE_KEY_VAR] = "the-key";

    expect(adminCredentials()).toEqual({
      clientEmail: "sa@operator-calling.iam.gserviceaccount.com",
      privateKey: "the-key",
    });
  });

  it("has no fallback - unset means undefined, not a default", () => {
    // The old module fell back through _PROD/_DEV names. A silent default here
    // is how a deployment ends up authenticating as the wrong project.
    process.env.FIREBASE_CLIENT_EMAIL_PROD = "prod@x.iam.gserviceaccount.com";
    process.env.FIREBASE_PRIVATE_KEY_PROD = "prod-key";
    try {
      const creds = adminCredentials();
      expect(creds.clientEmail).toBeUndefined();
      expect(creds.privateKey).toBeUndefined();
    } finally {
      delete process.env.FIREBASE_CLIENT_EMAIL_PROD;
      delete process.env.FIREBASE_PRIVATE_KEY_PROD;
    }
  });

  it("reads lazily, so a value set after import is picked up", () => {
    expect(adminCredentials().privateKey).toBeUndefined();
    process.env[PRIVATE_KEY_VAR] = "set-later";
    expect(adminCredentials().privateKey).toBe("set-later");
  });
});
