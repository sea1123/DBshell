/**
 * 发布编排：读安装包信息 → 建/找 Release → 传附件 → 更新 latest.json → 跑检测。
 *
 * 这里不碰 HTTP 服务器和 UI，gitee 客户端和 verify 都可注入，方便用假 Gitee 做单测。
 */
import fs from 'node:fs'
import path from 'node:path'
import { splitNotes, buildManifest } from './manifest.mjs'
import { normalizeVersion, versionFromFileName, sha256File, formatBytes } from './lib.mjs'

/** 每一步的初始列表（前端按 id 渲染） */
export function createSteps() {
  return [
    { id: 'local', title: '读取安装包并计算 sha256', status: 'pending', detail: '' },
    { id: 'release', title: '查找 / 创建 Gitee Release', status: 'pending', detail: '' },
    { id: 'upload', title: '上传安装包到 Release', status: 'pending', detail: '' },
    { id: 'manifest', title: '生成并提交 latest.json', status: 'pending', detail: '' },
    { id: 'verify', title: '检测更新源是否可查询', status: 'pending', detail: '' },
  ]
}

function errorText(err) {
  if (!err) return '未知错误'
  return err.message || String(err)
}

/**
 * @param {object} options
 * @param {object} options.gitee        createGitee() 的返回值
 * @param {object} options.config       resolveConfig() 的结果（要 owner/repo/branch/feedPath）
 * @param {string} options.filePath     安装包绝对路径
 * @param {string} [options.version]    版本号（不给就从文件名取）
 * @param {string} [options.notes]      更新说明（换行/分号分隔）
 * @param {boolean} [options.mandatory] 是否重要更新
 * @param {boolean} [options.verifySha] 检测时是否下载整包校验 sha256
 * @param {boolean} [options.skipUpload] 附件已经传过，跳过上传
 * @param {Function} options.verify     verifyPublish()
 * @param {(steps:Array)=>void} [options.onStep] 每步状态变化回调
 * @param {(line:string)=>void} [options.log]
 */
export async function runPublish({
  gitee,
  config,
  filePath,
  version: versionInput = '',
  notes = '',
  mandatory = false,
  verifySha = false,
  skipUpload = false,
  /** 发布成功后顺便写一份本地 latest.json（不传就不写；测试不传，避免覆盖真文件） */
  localFeedPath = '',
  verify,
  onStep = () => {},
  log = () => {},
}) {
  const steps = createSteps()
  const emit = () => onStep(steps.map((item) => ({ ...item })))
  const step = async (id, fn, { skip = false, skipDetail = '' } = {}) => {
    const target = steps.find((item) => item.id === id)
    if (skip) {
      target.status = 'skipped'
      target.detail = skipDetail
      emit()
      return null
    }
    target.status = 'running'
    target.startedAt = Date.now()
    emit()
    try {
      const detail = await fn(target)
      target.status = 'ok'
      target.detail = detail || ''
      target.endedAt = Date.now()
      emit()
      return detail
    } catch (err) {
      target.status = 'failed'
      target.detail = errorText(err)
      target.endedAt = Date.now()
      emit()
      throw err
    }
  }

  const fileName = path.basename(filePath)
  const version = normalizeVersion(versionInput) || versionFromFileName(fileName)

  try {
    if (!version) {
      throw new Error('拿不到版本号：文件名不是 DBShell-<版本>-setup.exe，请手动填写版本号')
    }
    const versionTag = `v${version}`

    // 1) 本地信息
    let local = null
    await step('local', async () => {
      const stat = fs.statSync(filePath)
      const sha256 = await sha256File(filePath)
      local = { size: stat.size, sha256, fileName, version }
      const detail = `${fileName} · v${version} · ${formatBytes(stat.size)} · sha256 ${sha256.slice(0, 12)}…`
      log(detail)
      return detail
    })

    // 2) Release
    let release = null
    await step('release', async () => {
      release = await gitee.getReleaseByTag(versionTag)
      if (release) {
        log(`Release ${versionTag} 已存在（id=${release.id}）`)
        return `已存在 ${versionTag}（id=${release.id}）`
      }
      release = await gitee.createRelease({
        tag: versionTag,
        name: `DBShell ${version}`,
        body: splitNotes(notes).join('\n'),
        targetCommitish: config.branch,
      })
      log(`已创建 Release ${versionTag}（id=${release.id}）`)
      return `新建 ${versionTag}（id=${release.id}）`
    })

    // 3) 上传附件：同名附件先删掉，避免重复
    let asset = null
    await step(
      'upload',
      async () => {
        const assets = await gitee.listAssets(release)
        const sameName = assets.filter((item) => String(item.name) === fileName)
        for (const item of sameName) {
          log(`删除同名旧附件 ${item.name}（id=${item.id}）`)
          await gitee.deleteAsset(release.id, item.id)
        }
        asset = await gitee.uploadAsset(release.id, filePath, fileName)
        const size = Number(asset.size || 0)
        const detail = `已上传 ${fileName}${size > 0 ? `（${formatBytes(size)}）` : ''}`
        log(detail)
        return detail
      },
      { skip: skipUpload, skipDetail: '已选择跳过上传（安装包之前传过）' },
    )

    // 4) latest.json
    const assetUrl =
      (asset && asset.browser_download_url) ||
      `https://gitee.com/${config.owner}/${config.repo}/releases/download/${versionTag}/${fileName}`

    const manifest = buildManifest({
      version,
      url: assetUrl,
      sha256: local.sha256,
      size: local.size,
      pubDate: new Date().toISOString().slice(0, 10),
      notes: splitNotes(notes),
      mandatory,
      homepage: `https://gitee.com/${config.owner}/${config.repo}/releases/tag/${versionTag}`,
    })

    await step('manifest', async () => {
      const current = await gitee.getFile(config.feedPath, config.branch)
      const content = `${JSON.stringify(manifest, null, 2)}\n`
      const message = `update ${config.feedPath} for v${version}`
      try {
        await gitee.putFile({
          filePath: config.feedPath,
          branch: config.branch,
          message,
          content,
          sha: current ? current.sha : undefined,
        })
      } catch (err) {
        // 并发/缓存导致的 sha 对不上：重新取一次再提交
        if (err && (err.status === 409 || err.status === 422 || /sha/i.test(errorText(err)))) {
          log('提交冲突，重新读取文件 sha 后重试一次…')
          const retryCurrent = await gitee.getFile(config.feedPath, config.branch)
          await gitee.putFile({
            filePath: config.feedPath,
            branch: config.branch,
            message,
            content,
            sha: retryCurrent ? retryCurrent.sha : undefined,
          })
        } else {
          throw err
        }
      }
      log(`${config.feedPath} 已更新（v${version}）`)
      if (localFeedPath) {
        try {
          fs.mkdirSync(path.dirname(localFeedPath), { recursive: true })
          fs.writeFileSync(localFeedPath, content, 'utf8')
          log(`本地也同步了一份：${localFeedPath}`)
        } catch (err) {
          log(`本地文件写入失败（不影响发布）：${errorText(err)}`)
        }
      }
      return `已提交 ${config.feedPath}（v${version}）`
    })

    // 5) 检测
    let verifyResult = null
    await step('verify', async () => {
      verifyResult = await verify({
        feedUrl: config.feedUrl,
        version,
        expected: { size: local.size, sha256: local.sha256, assetName: fileName },
        verifySha,
        log,
      })
      const failed = verifyResult.checks.filter((item) => !item.ok)
      if (!verifyResult.ok) {
        throw new Error(`检测未通过：${failed.map((item) => `${item.name}（${item.detail}）`).join('；')}`)
      }
      return `通过 ${verifyResult.checks.length} 项检查`
    })

    return {
      ok: true,
      version,
      tag: versionTag,
      fileName,
      feedUrl: config.feedUrl,
      manifest,
      releaseUrl: `https://gitee.com/${config.owner}/${config.repo}/releases/tag/${versionTag}`,
      verify: verifyResult,
      steps,
    }
  } catch (err) {
    log(`失败：${errorText(err)}`)
    return { ok: false, error: errorText(err), version, tag, steps }
  }
}

export { buildManifest }
