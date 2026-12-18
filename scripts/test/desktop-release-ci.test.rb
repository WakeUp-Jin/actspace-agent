require "minitest/autorun"
require "tmpdir"
require_relative "../desktop-release-ci"

class ReleaseCITest < Minitest::Test
  WORKFLOW = YAML.safe_load(File.read(".github/workflows/release.yml"))
  JOBS = WORKFLOW.fetch("jobs")
  STEPS = JOBS.dig("gate", "steps")
  CHECK = STEPS.find { |step| step["id"] == "check" }
  RELEASE_STEPS = JOBS.dig("release", "steps")
  PUBLISH = RELEASE_STEPS.find { |step| step["id"] == "publish" }.fetch("run")
  ENVIRONMENT = {
    "GITHUB_EVENT_NAME" => "workflow_run", "GITHUB_REPOSITORY" => "test/repo", "GITHUB_OUTPUT" => "/dev/stdout",
    "GITHUB_SHA" => "tested", "CI_HEAD_SHA" => "tested", "CI_RUN_ID" => "42",
    "RELEASE_TAG" => "v0.2.0-rc.1", "TITLE" => "Release title"
  }.freeze

  # Execute the workflow's actual shell with no network, tag creation or release writes.
  def simulate(script, overrides = {})
    stub = <<~'BASH'
      gh() {
        case "$1 $2" in
          "api repos/test/repo/contents/apps/desktop/package.json?ref=tested")
            echo '{"version":"0.2.0-rc.1"}' ;;
          "api repos/test/repo/git/matching-refs/tags/$RELEASE_TAG")
            [[ "${REFS:-}" != error ]] || return 1
            echo "${REFS:-}" ;;
          "api repos/test/repo/releases?per_page=100") echo "${RELEASES:-}" ;;
          "api repos/test/repo/commits/refs/tags/$RELEASE_TAG") echo "${TAG_SHA:-tested}" ;;
          "api repos/test/repo/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=tested&per_page=1")
            echo '{"workflow_runs":[{"id":12,"conclusion":"success"}]}' ;;
          "release create") echo "$*"; return "${CREATE_STATUS:-0}" ;;
          *) echo "Unexpected call: $*" >&2; return 1 ;;
        esac
      }
    BASH
    Open3.capture3(ENVIRONMENT.merge(overrides), "bash", "-c", stub + script)
  end

  def test_main_ci_only_and_default_checkout
    trigger = (WORKFLOW["on"] || WORKFLOW.fetch(true)).fetch("workflow_run")
    assert_equal({ "workflows" => ["CI"], "types" => ["completed"], "branches" => ["main"] }, trigger)
    condition = JOBS.dig("gate", "if")
    ["conclusion == 'success'", "event == 'push'", "head_branch == 'main'",
     "head_repository.full_name == github.repository", "path == '.github/workflows/ci.yml'"].each do |rule|
      assert_includes condition, "github.event.workflow_run.#{rule}"
    end
    assert_equal "${{ github.event.workflow_run.head_sha }}", CHECK.dig("env", "CI_HEAD_SHA")
    assert_nil WORKFLOW.dig("env", "RELEASE_SHA")
    %w[gate evaluation-cli package release].each do |job|
      checkouts = JOBS.dig(job, "steps").select { |step| step["uses"].to_s.start_with?("actions/checkout@") }
      refute_empty checkouts, job
      checkouts.each { |step| assert_nil step.dig("with", "ref"), job }
    end
    assert_equal false, JOBS.dig("release", "concurrency", "cancel-in-progress")
    assert_includes JOBS.dig("release", "concurrency", "group"), "needs.gate.outputs.tag"
    assert_includes JOBS.dig("release", "if"), "needs.gate.outputs.tag != ''"
  end

  def test_advanced_main_skips_before_looking_up_the_version
    out, err, status = simulate(CHECK.fetch("run"), "GITHUB_SHA" => "new-main", "RELEASE_TAG" => "")
    assert status.success?, err
    assert_includes out.lines.map(&:chomp), "skip=true"
    refute_match(/^(tag|run)=/, out)
  end

  def test_existing_tag_skips_before_packaging_and_is_rechecked_under_lock
    tag = "refs/tags/v0.2.0-rc.1"
    out, err, status = simulate(CHECK.fetch("run"), "RELEASE_TAG" => "", "REFS" => tag)
    assert status.success?, err
    assert_includes out, "skip=true"
    assert_equal "needs.gate.outputs.skip != 'true'", JOBS.dig("evaluation-cli", "if")
    out, err, status = simulate(PUBLISH, "REFS" => tag)
    assert status.success?, err
    refute_includes out, "release create"
    out, err, status = simulate(CHECK.fetch("run"), "RELEASE_TAG" => "", "REFS" => tag + "0")
    assert status.success?, err
    assert_equal ["tag=v0.2.0-rc.1", "run=42"], out.lines.map(&:chomp)
    [CHECK.fetch("run"), PUBLISH].each do |script|
      refute simulate(script, "REFS" => "error").last.success?
    end
  end

  def test_public_release_flags_and_commit
    %w[workflow_run push workflow_dispatch].each do |event|
      %w[v0.2.0 v0.2.0-rc.1 v0.2.0-beta.2].each do |tag|
        out, err, status = simulate(PUBLISH, "GITHUB_EVENT_NAME" => event, "RELEASE_TAG" => tag, "CI_HEAD_SHA" => nil)
        assert status.success?, err
        target = event == "workflow_run" ? "--target tested" : "--verify-tag"
        channel = tag.include?("-") ? "--prerelease --latest=false" : "--latest"
        assert_includes out, "release create #{tag} #{target} #{channel} --title"
        refute_includes out, "--draft"
      end
    end
    refute simulate(PUBLISH, "RELEASES" => "v0.2.0-rc.1").last.success?
    refute simulate(PUBLISH, "CREATE_STATUS" => "1").last.success?
    %w[push workflow_dispatch].each do |event|
      env = { "GITHUB_EVENT_NAME" => event, "CI_HEAD_SHA" => "" }
      out, err, status = simulate(CHECK.fetch("run"), env)
      assert status.success?, err
      assert_equal ["tag=v0.2.0-rc.1", "run=12"], out.lines.map(&:chomp)
      refute simulate(CHECK.fetch("run"), env.merge("RELEASE_TAG" => "vbad")).last.success?
      [CHECK.fetch("run"), PUBLISH].each do |script|
        refute simulate(script, env.merge("TAG_SHA" => "wrong")).last.success?
      end
    end
  end

  def test_pr_checks_notes_only_when_the_version_changes
    steps = YAML.safe_load(File.read(".github/workflows/ci.yml")).dig("jobs", "changes", "steps")
    check = steps.find { |step| step["run"].to_s.include?("check-notes") }
    assert_equal "github.event_name == 'pull_request'", check.fetch("if")
    script = <<~'BASH' + check.fetch("run")
      git() { [[ "$*" == "show HEAD^1:apps/desktop/package.json" ]] && echo "$BASE"; }
      node() { echo "$*"; }
    BASH
    out, err, status = Open3.capture3({ "BASE" => File.read("apps/desktop/package.json") }, "bash", "-c", script)
    assert status.success?, err
    assert_empty out
    out, err, status = Open3.capture3({ "BASE" => '{"version":"0.0.0"}' }, "bash", "-c", script)
    assert status.success?, err
    assert_equal "scripts/desktop-release.mjs check-notes", out.strip
  end

  def test_cleanup_only_targets_this_attempts_unpublished_upload
    marker = "<!-- desktop-release 42/2 -->"
    draft = { id: 7, draft: true, tag_name: ENVIRONMENT.fetch("RELEASE_TAG"), body: "notes\n#{marker}\n" }
    records = [draft, draft.merge(id: 8, draft: false), draft.merge(id: 9, tag_name: "v0.2.0"),
               draft.merge(id: 10, body: nil), draft.merge(id: 11, body: "<!-- desktop-release 42/1 -->")]
    env = ENVIRONMENT.merge("GITHUB_RUN_ID" => "42", "GITHUB_RUN_ATTEMPT" => "2", "RECORDS" => JSON.generate(records))
    script = <<~'BASH' + RELEASE_STEPS.last.fetch("run")
      gh() {
        if [[ "$2" == "repos/test/repo/releases?per_page=100" ]]; then
          printf '%s\n' "$RECORDS"
        else
          echo "$*"
        fi
      }
    BASH
    out, err, status = Open3.capture3(env, "bash", "-c", script)
    assert status.success?, err
    assert_equal "api --method DELETE repos/test/repo/releases/7", out.strip
  end

  def test_push_filters
    paths = ci_paths
    %w[README.md CHANGELOG.md docs/中文/说明.md .agents/a/b.md browser-bridge/docs/intro.md
       apps/site/a.md .github/ISSUE_TEMPLATE/bug.yml packages/a/README.md].each do |path|
      assert skipped_by_ci?(paths, path), path
    end
    %w[docs/roadmap.md docs/releases/feature-release-notes.md .github/workflows/ci.yml
       docs/design-docs/browser/agent-browser-use-command-surface.md
       docs/design-docs/agent-plugin-runtime/agent-contract-matrix.generated.md
       packages/a/file.md apps/site/sub/a.md apps/site/a.js .env].each do |path|
      refute skipped_by_ci?(paths, path), path
    end
  end

  def test_exact_run_is_authoritative
    check = CHECK
    assert_equal "github.event_name != 'pull_request'", check.fetch("if")
    script = "gh() { echo \"$RESPONSE\"; }\n" + check.fetch("run")
    [
      [[], "run=missing"],
      [[{ id: 17, conclusion: "success" }], "run=17"],
      [[{ conclusion: "failure" }], nil],
      [[{ conclusion: "cancelled" }], nil],
      [[{ status: "in_progress" }], nil]
    ].each do |runs, expected|
      env = { "GITHUB_OUTPUT" => "/dev/stdout", "GITHUB_REPOSITORY" => "test/repo", "GITHUB_SHA" => "abc",
              "GITHUB_EVENT_NAME" => "workflow_dispatch", "RELEASE_TAG" => "", "RESPONSE" => JSON.generate(workflow_runs: runs) }
      out, err, status = Open3.capture3(env, "bash", "-c", script)
      assert_equal !expected.nil?, status.success?, err
      assert_equal expected.to_s, out.strip
      assert_includes err, "仍在运行" if runs.first&.dig(:status) == "in_progress"
    end
  end

  def commit(path)
    File.write(path, path)
    command("git", "add", "--", path)
    command("git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false",
            "commit", "-qm", path)
    command("git", "rev-parse", "HEAD").strip
  end

  def test_fallback_requires_main_and_all_native_jobs
    gate = STEPS.find { |step| step.dig("env", "RUN_ID") }
    assert_equal "github.event_name != 'pull_request' && steps.check.outputs.skip != 'true'", gate.fetch("if")
    script = <<~BASH + gate.fetch("run")
      git() { echo main-sha; }
      ruby() { echo 17; }
      gh() { [[ "$2" == "repos/test/repo/actions/runs/17/jobs?per_page=100" ]] && echo "$JOBS"; }
    BASH
    names = ["CI 汇总"] + %w[windows macos ubuntu].map { |os| "构建与原生验证 (#{os}-latest)" }
    jobs = names.map { |name| { name: name, conclusion: "success" } }
    env = { "GITHUB_REPOSITORY" => "test/repo", "RUN_ID" => "missing", "GITHUB_SHA" => "main-sha",
            "JOBS" => JSON.generate(jobs: jobs) }
    assert Open3.capture3(env, "bash", "-c", script).last.success?
    refute Open3.capture3(env.merge("GITHUB_SHA" => "side-sha"), "bash", "-c", script).last.success?
    jobs.each do |job|
      env["JOBS"] = JSON.generate(jobs: jobs - [job])
      ["missing", "17"].each do |run|
        refute Open3.capture3(env.merge("RUN_ID" => run), "bash", "-c", script).last.success?, job[:name]
      end
    end
  end

  def test_walks_only_skipped_changes_and_checks_both_sides_of_renames
    paths = ci_paths
    Dir.mktmpdir do |dir|
      Dir.chdir(dir) do
        command("git", "init", "-q")
        base = commit("code.js")
        middle = commit("notes.md")
        tag = commit("README.md")
        visited = []
        run = ancestor_run(tag, paths) do |sha|
          visited << sha
          { "id" => 9, "conclusion" => "success" } if sha == base
        end
        assert_equal [middle, base], visited
        assert_equal 9, run

        command("git", "mv", "code.js", "code.md")
        moved = commit("code.md")
        assert_raises(SystemExit) { ancestor_run(moved, paths) { flunk "renamed code must block release" } }
      end
    end
  end
end
