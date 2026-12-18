# Only used for a main commit without a push run. Read the same ordered
# include/exclude list as GitHub without installing workspace dependencies.
require "json"
require "open3"
require "yaml"

def ci_paths
  workflow = YAML.safe_load(File.read(".github/workflows/ci.yml"))
  # Psych may read the unquoted YAML key "on" as true.
  paths = (workflow["on"] || workflow.fetch(true)).fetch("push").fetch("paths")
  # Only translate the current glob subset. New syntax must fail closed.
  unless paths.first == "**" && paths.all? { |rule| /\A!?[a-zA-Z0-9_.\/*-]+\z/.match?(rule) }
    abort "无法识别 CI push.paths，拒绝沿用祖先的检查结果"
  end
  paths.reverse.map do |rule|
    # FNM_PATHNAME only treats **/ as recursive, including zero directories.
    glob = rule.delete_prefix("!").sub(/\*\*\z/, "**/*")
    [glob, rule.start_with?("!")]
  end
end

def skipped_by_ci?(paths, path)
  paths.each do |glob, excluded|
    return excluded if File.fnmatch?(glob, path, File::FNM_PATHNAME | File::FNM_DOTMATCH)
  end
  false
end

def command(*args)
  output, status = Open3.capture2(*args)
  abort "#{args.first} 查询失败" unless status.success?
  output
end

def ancestor_run(sha, paths)
  commits = command("git", "rev-list", "--first-parent", sha).lines.map(&:chomp)
  commits.each_cons(2) do |child, parent|
    # Inspect both sides of renames, including changes beyond GitHub's diff limit.
    files = command("git", "diff", "--name-only", "--no-renames", "-z", parent, child)
    unless files.split("\0").all? { |path| skipped_by_ci?(paths, path) }
      abort "提交 #{child} 包含应运行 CI 的改动，拒绝沿用祖先的检查结果"
    end
    run = yield parent
    abort "main 祖先 #{parent} 的 CI 仍在运行，请等待完成后重试" if run && run["status"] == "in_progress"
    next unless run && run["conclusion"] == "success"

    warn "仅包含 CI 跳过的改动，核对 main 祖先 #{parent} 的 CI"
    return run.fetch("id")
  end
  abort "找不到已通过 main CI 的祖先提交"
end

if __FILE__ == $PROGRAM_NAME
  endpoint = "repos/#{ENV.fetch('GITHUB_REPOSITORY')}/actions/workflows/ci.yml/runs"
  puts ancestor_run(ENV.fetch("GITHUB_SHA"), ci_paths) { |sha|
    response = command("gh", "api", "#{endpoint}?event=push&branch=main&head_sha=#{sha}&per_page=1")
    JSON.parse(response).fetch("workflow_runs").first
  }
end
