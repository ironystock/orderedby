import { PermissionsBitField } from "discord.js";
import { z } from "zod";

export const VALID_PERMISSION_NAMES = new Set<string>(
  Object.keys(PermissionsBitField.Flags),
);

const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Must be a 6-digit hex color like #FF982D");

const slugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-_]*$/, "Must be lowercase letters, numbers, hyphens, or underscores");

const permissionNameSchema = z
  .string()
  .refine((val) => VALID_PERMISSION_NAMES.has(val), {
    message: "Unknown Discord permission flag",
  });

export const permissionRuleSchema = z.object({
  role: z.string().min(1), // role key or "@everyone"
  allow: z.array(permissionNameSchema).default([]),
  deny: z.array(permissionNameSchema).default([]),
});

export const linkSpecSchema = z.object({
  label: z.string().min(1).max(80),
  url: z.string().url(),
  description: z.string().max(200).optional(),
  emoji: z.string().max(32).optional(),
});

export const projectSpecSchema = z.object({
  key: slugSchema,
  name: z.string().min(1).max(80),
  status: z.string().min(1).max(60),
  summary: z.string().min(1).max(400),
  url: z.string().url().optional(),
  channelKey: slugSchema.optional(),
  feedbackChannelKey: slugSchema.optional(),
  roleKey: slugSchema.optional(),
});

export const brandSpecSchema = z.object({
  name: z.string().min(1).max(100),
  tagline: z.string().min(1).max(300),
  accentColor: hexColorSchema,
  secondaryColor: hexColorSchema.optional(),
  successColor: hexColorSchema.optional(),
  dangerColor: hexColorSchema.optional(),
  footerText: z.string().max(200).optional(),
  website: z.string().url().optional(),
  contactEmail: z.string().email().optional(),
  links: z.array(linkSpecSchema).default([]),
  projects: z.array(projectSpecSchema).default([]),
});

export const welcomeScreenChannelSchema = z.object({
  channelKey: slugSchema,
  description: z.string().min(1).max(50),
  emoji: z.string().max(32).optional(),
});

export const welcomeScreenSchema = z.object({
  enabled: z.boolean().default(true),
  description: z.string().max(140).optional(),
  channels: z.array(welcomeScreenChannelSchema).max(5).default([]),
});

export const onboardingOptionSchema = z.object({
  title: z.string().min(1).max(50),
  description: z.string().max(100).optional(),
  emoji: z.string().max(32).optional(),
  channelKeys: z.array(slugSchema).default([]),
  roleKeys: z.array(slugSchema).default([]),
});

export const onboardingPromptSchema = z.object({
  title: z.string().min(1).max(100),
  singleSelect: z.boolean().default(false),
  required: z.boolean().default(false),
  inOnboarding: z.boolean().default(true),
  type: z.enum(["multiple_choice", "dropdown"]).default("multiple_choice"),
  options: z.array(onboardingOptionSchema).min(1).max(50),
});

export const onboardingSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["default", "advanced"]).default("default"),
  defaultChannelKeys: z.array(slugSchema).default([]),
  prompts: z.array(onboardingPromptSchema).default([]),
});

export const serverSpecSchema = z.object({
  name: z.string().min(2).max(100),
  description: z.string().max(120).optional(),
  iconPath: z.string().min(1).optional(),
  bannerPath: z.string().min(1).optional(),
  verificationLevel: z
    .enum(["none", "low", "medium", "high", "very_high"])
    .default("low"),
  defaultMessageNotifications: z
    .enum(["all_messages", "only_mentions"])
    .default("only_mentions"),
  explicitContentFilter: z
    .enum(["disabled", "members_without_roles", "all_members"])
    .default("all_members"),
  systemChannelKey: slugSchema.optional(),
  rulesChannelKey: slugSchema.optional(),
  publicUpdatesChannelKey: slugSchema.optional(),
  welcomeScreen: welcomeScreenSchema.optional(),
  onboarding: onboardingSchema.optional(),
});

export const roleSpecSchema = z.object({
  key: slugSchema,
  name: z.string().min(1).max(100),
  color: hexColorSchema.default("#99AAB5"),
  hoist: z.boolean().default(false),
  mentionable: z.boolean().default(false),
  permissions: z.array(permissionNameSchema).default([]),
  category: z
    .enum(["staff", "member", "access", "game", "ping", "custom"])
    .default("custom"),
  selfAssignable: z.boolean().default(false),
  description: z.string().max(100).optional(),
  emoji: z.string().max(32).optional(),
  iconPath: z.string().min(1).optional(),
  unicodeEmoji: z.string().max(32).optional(),
  assignOnJoin: z.boolean().default(false),
  assignOnRulesAccept: z.boolean().default(false),
});

export const forumTagSchema = z.object({
  name: z.string().min(1).max(20),
  moderated: z.boolean().default(false),
  emoji: z.string().max(32).optional(),
});

export const channelSpecSchema = z.object({
  key: slugSchema,
  name: z.string().min(1).max(100),
  type: z.enum(["text", "announcement", "forum", "voice", "stage"]).default("text"),
  topic: z.string().max(4096).optional(),
  slowmodeSeconds: z.number().int().min(0).max(21600).default(0),
  nsfw: z.boolean().default(false),
  userLimit: z.number().int().min(0).max(99).optional(),
  bitrate: z.number().int().min(8000).max(384000).optional(),
  syncWithCategory: z.boolean().optional(),
  permissions: z.array(permissionRuleSchema).optional(),
  forumTags: z.array(forumTagSchema).max(20).optional(),
  defaultReactionEmoji: z.string().max(32).optional(),
  defaultSortOrder: z.enum(["latest_activity", "creation_date"]).optional(),
  defaultForumLayout: z.enum(["not_set", "list_view", "gallery_view"]).optional(),
});

export const categorySpecSchema = z.object({
  key: slugSchema,
  name: z.string().min(1).max(100),
  permissions: z.array(permissionRuleSchema).default([]),
  channels: z.array(channelSpecSchema).default([]),
});

export const embedFieldSchema = z.object({
  name: z.string().min(1).max(256),
  value: z.string().min(1).max(1024),
  inline: z.boolean().default(false),
});

export const embedSpecSchema = z.object({
  title: z.string().max(256).optional(),
  description: z.string().max(4096).optional(),
  color: z
    .union([hexColorSchema, z.enum(["accent", "secondary", "success", "danger"])])
    .default("accent"),
  fields: z.array(embedFieldSchema).max(25).default([]),
  footer: z.string().max(2048).optional(),
  imageUrl: z.string().url().optional(),
  thumbnailUrl: z.string().url().optional(),
});

const buttonStyleSchema = z
  .enum(["primary", "secondary", "success", "danger"])
  .default("primary");

export const panelComponentSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("rules_accept"),
    label: z.string().min(1).max(80),
    emoji: z.string().max(32).optional(),
    style: buttonStyleSchema,
  }),
  z.object({
    type: z.literal("role_buttons"),
    roleKeys: z.array(slugSchema).min(1).max(25),
    style: buttonStyleSchema.default("secondary"),
    exclusive: z.boolean().default(false),
  }),
  z.object({
    type: z.literal("role_select"),
    placeholder: z.string().min(1).max(150),
    roleKeys: z.array(slugSchema).min(1).max(25),
    minValues: z.number().int().min(0).max(25).default(0),
    maxValues: z.number().int().min(1).max(25).optional(),
    exclusive: z.boolean().default(false),
  }),
  z.object({
    type: z.literal("support_ticket"),
    label: z.string().min(1).max(80),
    emoji: z.string().max(32).optional(),
    style: buttonStyleSchema,
    modalTitle: z.string().min(1).max(45).optional(),
  }),
  z.object({
    type: z.literal("application_form"),
    label: z.string().min(1).max(80),
    emoji: z.string().max(32).optional(),
    style: buttonStyleSchema,
    modalTitle: z.string().min(1).max(45),
    reviewChannelKey: slugSchema,
    grantRoleKey: slugSchema.optional(),
    fields: z
      .array(
        z.object({
          key: slugSchema,
          label: z.string().min(1).max(45),
          placeholder: z.string().max(100).optional(),
          style: z.enum(["short", "paragraph"]).default("short"),
          required: z.boolean().default(true),
          maxLength: z.number().int().min(1).max(1500).default(500),
        }),
      )
      .min(1)
      .max(5),
  }),
  z.object({
    type: z.literal("link_buttons"),
    buttons: z
      .array(
        z.object({
          label: z.string().min(1).max(80),
          url: z.string().url(),
          emoji: z.string().max(32).optional(),
        }),
      )
      .min(1)
      .max(5),
  }),
]);

export const panelSpecSchema = z.object({
  key: slugSchema,
  channelKey: slugSchema,
  pin: z.boolean().default(false),
  content: z.string().max(2000).optional(),
  embeds: z.array(embedSpecSchema).min(1).max(10),
  components: z.array(panelComponentSchema).default([]),
});

export const autoModTriggerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mention_spam"),
    limit: z.number().int().min(1).max(50),
  }),
  z.object({
    type: z.literal("keyword_preset"),
    presets: z
      .array(z.enum(["profanity", "sexual_content", "slurs"]))
      .min(1),
    allowList: z.array(z.string().min(1).max(60)).max(100).default([]),
  }),
  z.object({
    type: z.literal("keyword"),
    keywords: z.array(z.string().min(1).max(60)).max(1000).default([]),
    regexPatterns: z.array(z.string().min(1).max(260)).max(10).default([]),
    allowList: z.array(z.string().min(1).max(60)).max(100).default([]),
  }),
  z.object({
    type: z.literal("spam"),
  }),
]);

export const autoModActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("block_message"),
    customMessage: z.string().max(150).optional(),
  }),
  z.object({
    type: z.literal("alert"),
    channelKey: slugSchema,
  }),
  z.object({
    type: z.literal("timeout"),
    durationSeconds: z.number().int().min(1).max(2419200),
  }),
]);

export const autoModRuleSchema = z.object({
  key: slugSchema,
  name: z.string().min(1).max(100),
  enabled: z.boolean().default(true),
  trigger: autoModTriggerSchema,
  exemptRoleKeys: z.array(slugSchema).max(20).default([]),
  exemptChannelKeys: z.array(slugSchema).max(50).default([]),
  actions: z.array(autoModActionSchema).min(1),
});

export const emojiSpecSchema = z.object({
  key: slugSchema,
  name: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-zA-Z0-9_]+$/, "Emoji name must be alphanumeric/underscore"),
  imagePath: z.string().min(1),
});

export const stickerSpecSchema = z.object({
  key: slugSchema,
  name: z.string().min(2).max(30),
  tags: z.string().min(1).max(200),
  description: z.string().max(100).optional(),
  imagePath: z.string().min(1),
});

export const botConfigSchema = z.object({
  staffRoleKeys: z.array(slugSchema).default([]),
  adminRoleKeys: z.array(slugSchema).default([]),
  modLogChannelKey: slugSchema.optional(),
  welcomeChannelKey: slugSchema.optional(),
  welcomeMessage: z.string().max(1800).optional(),
  support: z
    .object({
      channelKey: slugSchema,
      staffRoleKeys: z.array(slugSchema).optional(),
      welcomeMessage: z.string().max(1800).optional(),
      autoArchiveMinutes: z
        .union([
          z.literal(60),
          z.literal(1440),
          z.literal(4320),
          z.literal(10080),
        ])
        .default(4320),
    })
    .optional(),
  catalogCommand: z
    .object({
      name: z
        .string()
        .min(1)
        .max(32)
        .regex(/^[a-z0-9_-]+$/),
      description: z.string().min(1).max(100),
    })
    .default({
      name: "projects",
      description: "Browse studio projects and official links",
    }),
  feedback: z
    .object({
      enabled: z.boolean().default(true),
      defaultChannelKey: slugSchema.optional(),
    })
    .default({ enabled: true }),
  logging: z
    .object({
      memberJoinLeave: z.boolean().default(true),
      messageDelete: z.boolean().default(false),
      messageEdit: z.boolean().default(false),
      modActions: z.boolean().default(true),
    })
    .default({
      memberJoinLeave: true,
      messageDelete: false,
      messageEdit: false,
      modActions: true,
    }),
});

export const guildBlueprintSchema = z.object({
  $schema: z.string().optional(),
  extends: z.string().min(1).optional(),
  schemaVersion: z.literal("1"),
  id: slugSchema,
  brand: brandSpecSchema,
  server: serverSpecSchema,
  roles: z.array(roleSpecSchema).default([]),
  categories: z.array(categorySpecSchema).default([]),
  panels: z.array(panelSpecSchema).default([]),
  autoMod: z.array(autoModRuleSchema).default([]),
  emojis: z.array(emojiSpecSchema).default([]),
  stickers: z.array(stickerSpecSchema).default([]),
  bot: botConfigSchema.prefault({}),
});

export type GuildBlueprint = z.infer<typeof guildBlueprintSchema>;
export type RoleSpec = z.infer<typeof roleSpecSchema>;
export type CategorySpec = z.infer<typeof categorySpecSchema>;
export type ChannelSpec = z.infer<typeof channelSpecSchema>;
export type PermissionRule = z.infer<typeof permissionRuleSchema>;
export type PanelSpec = z.infer<typeof panelSpecSchema>;
export type EmbedSpec = z.infer<typeof embedSpecSchema>;
export type PanelComponentSpec = z.infer<typeof panelComponentSchema>;
export type AutoModRuleSpec = z.infer<typeof autoModRuleSchema>;
export type EmojiSpec = z.infer<typeof emojiSpecSchema>;
export type StickerSpec = z.infer<typeof stickerSpecSchema>;
export type BotConfig = z.infer<typeof botConfigSchema>;
