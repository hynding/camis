// The few GitHub REST calls the watcher makes, with the workflow's token.
type Json = Record<string, unknown>;

export class GitHub {
  constructor(
    private readonly token: string | undefined,
    private readonly api = "https://api.github.com",
  ) {}

  async call<T = Json>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.api}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(this.token === undefined ? {} : { Authorization: `Bearer ${this.token}` }),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 500)}`);
    return (text === "" ? {} : JSON.parse(text)) as T;
  }

  /** Creates the label if the repository lacks it; an existing one answers 422, which is fine. */
  async ensureLabel(repo: string, name: string, color: string, description: string): Promise<void> {
    await this.call("POST", `/repos/${repo}/labels`, { name, color, description }).catch(
      (error: Error) => {
        if (!error.message.includes(" 422:")) throw error;
      },
    );
  }

  async openIssues(repo: string, label: string): Promise<{ number: number; body: string }[]> {
    const issues = await this.call<
      { number: number; body: string | null; pull_request?: unknown }[]
    >("GET", `/repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`);
    return issues
      .filter((i) => i.pull_request === undefined)
      .map((i) => ({ number: i.number, body: i.body ?? "" }));
  }
}
