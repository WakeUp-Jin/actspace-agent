require "minitest/autorun"
require "tmpdir"
require_relative "../desktop-release-ci"

class ReleaseCITest < Minitest::Test
  STEPS = YAML.safe_load(File.read(".github/workflows/release.yml")).dig("jobs", "evaluation-cli", "steps")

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
    check = STEPS.find { |step| step["id"] == "check" }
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
              "RELEASE_TAG" => "", "RESPONSE" => JSON.generate(workflow_runs: runs) }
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
    assert_equal "github.event_name != 'pull_request'", gate.fetch("if")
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
      refute Open3.capture3(env, "bash", "-c", script).last.success?, job[:name]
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
