import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  type ChannelSpec,
  type GuildBlueprint,
  guildBlueprintSchema,
} from "./blueprint.js";

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  blueprint?: GuildBlueprint;
  baseDir: string;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export function resolveBlueprintAsset(baseDir: string, assetPath: string): string {
  return path.isAbsolute(assetPath) ? assetPath : path.resolve(baseDir, assetPath);
}

export function validateBlueprintObject(
  raw: unknown,
  baseDir: string,
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const parsed = guildBlueprintSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        path: issue.path.join(".") || "(root)",
        message: issue.message,
      });
    }
    return { ok: false, baseDir, errors, warnings };
  }

  const bp = parsed.data;

  // 1. Check unique keys
  const roleKeys = new Set<string>();
  const roleMap = new Map(bp.roles.map((r) => [r.key, r]));
  for (const [idx, role] of bp.roles.entries()) {
    if (roleKeys.has(role.key)) {
      errors.push({
        path: `roles[${idx}].key`,
        message: `Duplicate role key "${role.key}"`,
      });
    }
    roleKeys.add(role.key);
  }

  const categoryKeys = new Set<string>();
  const channelMap = new Map<string, ChannelSpec>();
  for (const [cIdx, cat] of bp.categories.entries()) {
    if (categoryKeys.has(cat.key)) {
      errors.push({
        path: `categories[${cIdx}].key`,
        message: `Duplicate category key "${cat.key}"`,
      });
    }
    categoryKeys.add(cat.key);

    for (const [pIdx, perm] of cat.permissions.entries()) {
      if (perm.role !== "@everyone" && !roleKeys.has(perm.role)) {
        errors.push({
          path: `categories[${cIdx}].permissions[${pIdx}].role`,
          message: `Unknown role key "${perm.role}"`,
        });
      }
    }

    for (const [chIdx, ch] of cat.channels.entries()) {
      if (channelMap.has(ch.key)) {
        errors.push({
          path: `categories[${cIdx}].channels[${chIdx}].key`,
          message: `Duplicate channel key "${ch.key}"`,
        });
      }
      channelMap.set(ch.key, ch);

      if (ch.type !== "forum" && ch.topic && ch.topic.length > 1024) {
        errors.push({
          path: `categories[${cIdx}].channels[${chIdx}].topic`,
          message: "Topic must be 1024 characters or fewer for non-forum channels",
        });
      }

      if (ch.type !== "forum" && ch.forumTags?.length) {
        warnings.push({
          path: `categories[${cIdx}].channels[${chIdx}].forumTags`,
          message: `forumTags ignored on non-forum channel "${ch.key}"`,
        });
      }

      for (const [pIdx, perm] of (ch.permissions ?? []).entries()) {
        if (perm.role !== "@everyone" && !roleKeys.has(perm.role)) {
          errors.push({
            path: `categories[${cIdx}].channels[${chIdx}].permissions[${pIdx}].role`,
            message: `Unknown role key "${perm.role}"`,
          });
        }
      }
    }
  }

  // 2. Server channel & asset refs
  const checkChannelRef = (ref: string | undefined, refPath: string) => {
    if (ref && !channelMap.has(ref)) {
      errors.push({ path: refPath, message: `Unknown channel key "${ref}"` });
    }
  };
  const checkRoleRef = (ref: string | undefined, refPath: string) => {
    if (ref && !roleKeys.has(ref)) {
      errors.push({ path: refPath, message: `Unknown role key "${ref}"` });
    }
  };
  const checkAssetRef = (assetPath: string | undefined, refPath: string) => {
    if (!assetPath) return;
    const resolved = resolveBlueprintAsset(baseDir, assetPath);
    if (!existsSync(resolved)) {
      errors.push({
        path: refPath,
        message: `Asset file not found: ${resolved}`,
      });
    }
  };

  checkChannelRef(bp.server.systemChannelKey, "server.systemChannelKey");
  checkChannelRef(bp.server.rulesChannelKey, "server.rulesChannelKey");
  checkChannelRef(bp.server.publicUpdatesChannelKey, "server.publicUpdatesChannelKey");
  checkAssetRef(bp.server.iconPath, "server.iconPath");
  checkAssetRef(bp.server.bannerPath, "server.bannerPath");

  for (const [idx, role] of bp.roles.entries()) {
    checkAssetRef(role.iconPath, `roles[${idx}].iconPath`);
  }

  if (bp.server.welcomeScreen) {
    for (const [idx, wc] of bp.server.welcomeScreen.channels.entries()) {
      checkChannelRef(wc.channelKey, `server.welcomeScreen.channels[${idx}].channelKey`);
    }
  }

  if (bp.server.onboarding) {
    for (const [idx, chKey] of bp.server.onboarding.defaultChannelKeys.entries()) {
      checkChannelRef(chKey, `server.onboarding.defaultChannelKeys[${idx}]`);
    }
    for (const [pIdx, prompt] of bp.server.onboarding.prompts.entries()) {
      for (const [oIdx, opt] of prompt.options.entries()) {
        for (const chKey of opt.channelKeys) {
          checkChannelRef(chKey, `server.onboarding.prompts[${pIdx}].options[${oIdx}].channelKeys`);
        }
        for (const rKey of opt.roleKeys) {
          checkRoleRef(rKey, `server.onboarding.prompts[${pIdx}].options[${oIdx}].roleKeys`);
        }
      }
    }
  }

  // 3. Brand project refs
  for (const [idx, proj] of bp.brand.projects.entries()) {
    checkChannelRef(proj.channelKey, `brand.projects[${idx}].channelKey`);
    checkChannelRef(proj.feedbackChannelKey, `brand.projects[${idx}].feedbackChannelKey`);
    checkRoleRef(proj.roleKey, `brand.projects[${idx}].roleKey`);
  }

  // 4. Panels validation
  const panelKeys = new Set<string>();
  for (const [idx, panel] of bp.panels.entries()) {
    if (panelKeys.has(panel.key)) {
      errors.push({
        path: `panels[${idx}].key`,
        message: `Duplicate panel key "${panel.key}"`,
      });
    }
    panelKeys.add(panel.key);

    const target = channelMap.get(panel.channelKey);
    if (!target) {
      errors.push({
        path: `panels[${idx}].channelKey`,
        message: `Unknown channel key "${panel.channelKey}"`,
      });
    } else if (target.type !== "text" && target.type !== "announcement") {
      errors.push({
        path: `panels[${idx}].channelKey`,
        message: `Panel "${panel.key}" targets ${target.type} channel "${target.key}", but panels require text or announcement channels`,
      });
    }

    let actionRowsUsed = 0;
    for (const [cIdx, comp] of panel.components.entries()) {
      if (comp.type === "role_buttons") {
        actionRowsUsed += Math.ceil(comp.roleKeys.length / 5);
        for (const rKey of comp.roleKeys) {
          const role = roleMap.get(rKey);
          if (!role) {
            errors.push({
              path: `panels[${idx}].components[${cIdx}].roleKeys`,
              message: `Unknown role key "${rKey}"`,
            });
          } else if (!role.selfAssignable) {
            errors.push({
              path: `panels[${idx}].components[${cIdx}].roleKeys`,
              message: `Role "${rKey}" is referenced in role_buttons but selfAssignable is false`,
            });
          }
        }
      } else if (comp.type === "role_select") {
        actionRowsUsed += 1;
        for (const rKey of comp.roleKeys) {
          const role = roleMap.get(rKey);
          if (!role) {
            errors.push({
              path: `panels[${idx}].components[${cIdx}].roleKeys`,
              message: `Unknown role key "${rKey}"`,
            });
          } else if (!role.selfAssignable) {
            errors.push({
              path: `panels[${idx}].components[${cIdx}].roleKeys`,
              message: `Role "${rKey}" is referenced in role_select but selfAssignable is false`,
            });
          }
        }
      } else if (comp.type === "application_form") {
        actionRowsUsed += 1;
        const reviewCh = channelMap.get(comp.reviewChannelKey);
        if (!reviewCh) {
          errors.push({
            path: `panels[${idx}].components[${cIdx}].reviewChannelKey`,
            message: `Unknown channel key "${comp.reviewChannelKey}"`,
          });
        } else if (reviewCh.type !== "text" && reviewCh.type !== "announcement") {
          errors.push({
            path: `panels[${idx}].components[${cIdx}].reviewChannelKey`,
            message: `Application review channel "${comp.reviewChannelKey}" must be a text or announcement channel`,
          });
        }
        checkRoleRef(
          comp.grantRoleKey,
          `panels[${idx}].components[${cIdx}].grantRoleKey`,
        );
      } else {
        actionRowsUsed += 1;
      }
    }

    if (actionRowsUsed > 5) {
      errors.push({
        path: `panels[${idx}].components`,
        message: `Panel "${panel.key}" requires ${actionRowsUsed} action rows (Discord limit is 5)`,
      });
    }
  }

  // 5. AutoMod validation
  const autoModKeys = new Set<string>();
  for (const [idx, rule] of bp.autoMod.entries()) {
    if (autoModKeys.has(rule.key)) {
      errors.push({
        path: `autoMod[${idx}].key`,
        message: `Duplicate autoMod rule key "${rule.key}"`,
      });
    }
    autoModKeys.add(rule.key);

    for (const rKey of rule.exemptRoleKeys) {
      checkRoleRef(rKey, `autoMod[${idx}].exemptRoleKeys`);
    }
    for (const chKey of rule.exemptChannelKeys) {
      checkChannelRef(chKey, `autoMod[${idx}].exemptChannelKeys`);
    }
    for (const [aIdx, action] of rule.actions.entries()) {
      if (action.type === "alert") {
        checkChannelRef(action.channelKey, `autoMod[${idx}].actions[${aIdx}].channelKey`);
      }
    }
  }

  // 6. Emojis & Stickers validation
  const emojiKeys = new Set<string>();
  for (const [idx, emoji] of bp.emojis.entries()) {
    if (emojiKeys.has(emoji.key)) {
      errors.push({
        path: `emojis[${idx}].key`,
        message: `Duplicate emoji key "${emoji.key}"`,
      });
    }
    emojiKeys.add(emoji.key);
    checkAssetRef(emoji.imagePath, `emojis[${idx}].imagePath`);
  }

  const stickerKeys = new Set<string>();
  for (const [idx, sticker] of bp.stickers.entries()) {
    if (stickerKeys.has(sticker.key)) {
      errors.push({
        path: `stickers[${idx}].key`,
        message: `Duplicate sticker key "${sticker.key}"`,
      });
    }
    stickerKeys.add(sticker.key);
    checkAssetRef(sticker.imagePath, `stickers[${idx}].imagePath`);
  }

  // 7. Bot config refs
  for (const rKey of bp.bot.staffRoleKeys) {
    checkRoleRef(rKey, "bot.staffRoleKeys");
  }
  for (const rKey of bp.bot.adminRoleKeys) {
    checkRoleRef(rKey, "bot.adminRoleKeys");
  }
  checkChannelRef(bp.bot.modLogChannelKey, "bot.modLogChannelKey");
  checkChannelRef(bp.bot.welcomeChannelKey, "bot.welcomeChannelKey");
  if (bp.bot.support) {
    checkChannelRef(bp.bot.support.channelKey, "bot.support.channelKey");
    for (const rKey of bp.bot.support.staffRoleKeys ?? []) {
      checkRoleRef(rKey, "bot.support.staffRoleKeys");
    }
  }
  if (bp.bot.feedback.defaultChannelKey) {
    checkChannelRef(bp.bot.feedback.defaultChannelKey, "bot.feedback.defaultChannelKey");
  }

  return {
    ok: errors.length === 0,
    blueprint: errors.length === 0 ? bp : undefined,
    baseDir,
    errors,
    warnings,
  };
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function rebaseAssetPath(
  assetPath: unknown,
  fromDir: string,
  toDir: string,
): unknown {
  if (typeof assetPath !== "string" || !assetPath || path.isAbsolute(assetPath)) {
    return assetPath;
  }
  const abs = path.resolve(fromDir, assetPath);
  return path.relative(toDir, abs).split(path.sep).join("/");
}

function rebaseParentAssets(
  parent: Record<string, unknown>,
  parentDir: string,
  childDir: string,
): Record<string, unknown> {
  if (path.resolve(parentDir) === path.resolve(childDir)) return parent;
  const copy: Record<string, unknown> = structuredClone(parent);
  if (isPlainObject(copy.server)) {
    copy.server.iconPath = rebaseAssetPath(copy.server.iconPath, parentDir, childDir);
    copy.server.bannerPath = rebaseAssetPath(copy.server.bannerPath, parentDir, childDir);
  }
  if (Array.isArray(copy.roles)) {
    for (const r of copy.roles) {
      if (isPlainObject(r)) {
        r.iconPath = rebaseAssetPath(r.iconPath, parentDir, childDir);
      }
    }
  }
  for (const field of ["emojis", "stickers"] as const) {
    const arr = copy[field];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (isPlainObject(item)) {
          item.imagePath = rebaseAssetPath(item.imagePath, parentDir, childDir);
        }
      }
    }
  }
  return copy;
}

function mergeKeyedArray(parentArr: unknown, childArr: unknown): unknown[] {
  const base = Array.isArray(parentArr) ? parentArr : [];
  const next = Array.isArray(childArr) ? childArr : [];
  if (base.length === 0) return next;
  if (next.length === 0) return base;

  const result = base.map((item) => structuredClone(item));
  const indexByKey = new Map<string, number>();
  result.forEach((item, idx) => {
    if (isPlainObject(item) && typeof item.key === "string") {
      indexByKey.set(item.key, idx);
    }
  });

  for (const item of next) {
    if (isPlainObject(item) && typeof item.key === "string" && indexByKey.has(item.key)) {
      const idx = indexByKey.get(item.key)!;
      const existing = result[idx];
      if (isPlainObject(existing)) {
        result[idx] = { ...existing, ...item };
      } else {
        result[idx] = item;
      }
    } else {
      result.push(item);
    }
  }
  return result;
}

function mergeCategories(parentCats: unknown, childCats: unknown): unknown[] {
  const base = Array.isArray(parentCats) ? parentCats : [];
  const next = Array.isArray(childCats) ? childCats : [];
  if (base.length === 0) return next;
  if (next.length === 0) return base;

  const result = base.map((c) => structuredClone(c));
  const indexByKey = new Map<string, number>();
  result.forEach((c, idx) => {
    if (isPlainObject(c) && typeof c.key === "string") {
      indexByKey.set(c.key, idx);
    }
  });

  for (const cat of next) {
    if (isPlainObject(cat) && typeof cat.key === "string" && indexByKey.has(cat.key)) {
      const idx = indexByKey.get(cat.key)!;
      const existing = result[idx];
      if (isPlainObject(existing)) {
        result[idx] = {
          ...existing,
          ...cat,
          channels: mergeKeyedArray(existing.channels, cat.channels),
        };
      } else {
        result[idx] = cat;
      }
    } else {
      result.push(cat);
    }
  }
  return result;
}

function mergeObjects(
  parent: Record<string, unknown>,
  child: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...parent };
  for (const [k, v] of Object.entries(child)) {
    if (v === undefined) continue;
    const prev = out[k];
    if (isPlainObject(prev) && isPlainObject(v)) {
      out[k] = mergeObjects(prev, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function mergeBlueprintObjects(
  parent: Record<string, unknown>,
  child: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...parent, ...child };
  delete merged.extends;

  if (isPlainObject(parent.brand) || isPlainObject(child.brand)) {
    const pBrand = isPlainObject(parent.brand) ? parent.brand : {};
    const cBrand = isPlainObject(child.brand) ? child.brand : {};
    merged.brand = {
      ...mergeObjects(pBrand, cBrand),
      projects: mergeKeyedArray(pBrand.projects, cBrand.projects),
    };
  }
  if (isPlainObject(parent.server) || isPlainObject(child.server)) {
    merged.server = mergeObjects(
      isPlainObject(parent.server) ? parent.server : {},
      isPlainObject(child.server) ? child.server : {},
    );
  }
  if (isPlainObject(parent.bot) || isPlainObject(child.bot)) {
    merged.bot = mergeObjects(
      isPlainObject(parent.bot) ? parent.bot : {},
      isPlainObject(child.bot) ? child.bot : {},
    );
  }

  merged.roles = mergeKeyedArray(parent.roles, child.roles);
  merged.categories = mergeCategories(parent.categories, child.categories);
  merged.panels = mergeKeyedArray(parent.panels, child.panels);
  merged.autoMod = mergeKeyedArray(parent.autoMod, child.autoMod);
  merged.emojis = mergeKeyedArray(parent.emojis, child.emojis);
  merged.stickers = mergeKeyedArray(parent.stickers, child.stickers);

  return merged;
}

function resolveBlueprintWithExtends(
  absPath: string,
  visited: Set<string>,
): { ok: true; data: unknown } | { ok: false; error: ValidationIssue } {
  if (visited.has(absPath)) {
    return {
      ok: false,
      error: {
        path: "extends",
        message: `Circular blueprint extends detected involving: ${absPath}`,
      },
    };
  }
  visited.add(absPath);

  if (!existsSync(absPath)) {
    return {
      ok: false,
      error: { path: "(file)", message: `Blueprint file not found: ${absPath}` },
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(readFileSync(absPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      error: {
        path: "(json)",
        message: `Invalid JSON in ${absPath}: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }

  if (isPlainObject(parsedJson) && typeof parsedJson.extends === "string" && parsedJson.extends.trim()) {
    const childDir = path.dirname(absPath);
    const parentAbsPath = path.resolve(childDir, parsedJson.extends);
    const parentResolved = resolveBlueprintWithExtends(parentAbsPath, visited);
    if (!parentResolved.ok) return parentResolved;
    if (!isPlainObject(parentResolved.data)) {
      return {
        ok: false,
        error: {
          path: "extends",
          message: `Parent blueprint at ${parentAbsPath} must be a JSON object`,
        },
      };
    }
    const rebasedParent = rebaseParentAssets(
      parentResolved.data,
      path.dirname(parentAbsPath),
      childDir,
    );
    return {
      ok: true,
      data: mergeBlueprintObjects(rebasedParent, parsedJson),
    };
  }

  return { ok: true, data: parsedJson };
}

export function loadAndValidateBlueprint(filePath: string): ValidationResult {
  const absPath = path.resolve(filePath);
  const baseDir = path.dirname(absPath);

  const resolved = resolveBlueprintWithExtends(absPath, new Set());
  if (!resolved.ok) {
    return {
      ok: false,
      baseDir,
      errors: [resolved.error],
      warnings: [],
    };
  }

  return validateBlueprintObject(resolved.data, baseDir);
}
