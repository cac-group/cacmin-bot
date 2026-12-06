import { bold, type FmtString, fmt } from "telegraf/format";

export type HelpRole = "pleb" | "elevated" | "admin" | "owner";

export const ALL_ROLES: readonly HelpRole[] = [
	"pleb",
	"elevated",
	"admin",
	"owner",
];
export const ELEVATED_ROLES: readonly HelpRole[] = [
	"elevated",
	"admin",
	"owner",
];
export const ADMIN_ROLES: readonly HelpRole[] = ["admin", "owner"];
export const OWNER_ROLES: readonly HelpRole[] = ["owner"];

/**
 * A node in the help tree. Leaf nodes carry `content`; branch nodes carry
 * `children`. Every node declares the roles that may view it, so sensitive
 * topics and functions stay hidden from lower-tier users.
 */
export interface HelpNode {
	/** Unique navigation key, e.g. "wallet:account". */
	key: string;
	/** Button label and section heading. */
	title: string;
	/** Roles allowed to access this node and its subtree. */
	roles: readonly HelpRole[];
	/** Leaf content; required when the node has no children. */
	content?: FmtString;
	/** Sub-sections; required when the node has no content. */
	children?: readonly HelpNode[];
}

/** Return true when the given role may access the node. */
export function canAccessHelpNode(node: HelpNode, role: HelpRole): boolean {
	return node.roles.includes(role);
}

/** Recursively locate a node by its full key. */
export function findHelpNode(
	nodes: readonly HelpNode[],
	key: string,
): HelpNode | null {
	for (const node of nodes) {
		if (node.key === key) return node;
		if (node.children) {
			const found = findHelpNode(node.children, key);
			if (found) return found;
		}
	}
	return null;
}

/** Return the parent key for a node key, or null when it has no parent. */
export function parentHelpKey(key: string): string | null {
	const separator = key.lastIndexOf(":");
	return separator === -1 ? null : key.slice(0, separator);
}

/** The role-gated, categorized help tree. */
export const helpTree: readonly HelpNode[] = [
	{
		key: "wallet",
		title: "Wallet",
		roles: ALL_ROLES,
		children: [
			{
				key: "wallet:account",
				title: "Balance & History",
				roles: ALL_ROLES,
				content: fmt([
					bold("Balance & History"),
					"\n\n",
					"/balance (or /bal)\n",
					"  View your JUNO and CAC balances in the internal wallet.\n\n",
					"/transactions [@user|userId] (or /history)\n",
					"  View your 10 most recent transactions. Owners may pass a target user to inspect someone else's history.\n\n",
					"/wallethelp\n",
					"  Display the detailed wallet command reference.",
				]),
			},
			{
				key: "wallet:deposits",
				title: "Deposits",
				roles: ALL_ROLES,
				content: fmt([
					bold("Deposits"),
					"\n\n",
					"/deposit [juno|cac]\n",
					"  Get your deposit address and memo. Send JUNO on Juno or CAC on Osmosis with your memo to credit your account. Defaults to JUNO.\n\n",
					"/verifydeposit <txhash> [juno|cac]\n",
					"  Verify and credit your own deposit transaction by hash. Defaults to JUNO.\n\n",
					"/claimdeposit <txhash> [juno|cac]\n",
					"  If a deposit was missed, send its hash and the bot will verify it on-chain and credit the user id in the memo.\n\n",
					"/checkdeposit <txhash> (or /checktx)\n",
					"  Check whether a specific deposit transaction has already been processed.\n\n",
					"/unclaimeddeposits\n",
					"  View the current UNCLAIMED deposit pool and recent deposits that arrived with a missing or invalid memo.",
				]),
			},
			{
				key: "wallet:send",
				title: "Send & Withdraw",
				roles: ALL_ROLES,
				content: fmt([
					bold("Send & Withdraw"),
					"\n\n",
					"/withdraw <amount> <address> [juno|cac]\n",
					"  Send JUNO to a Juno address or CAC to an Osmosis address. JUNO withdrawals charge the configured network fee; CAC withdrawals have no internal fee. Defaults to JUNO.\n\n",
					"/send <amount> <user> [juno|cac] (or /transfer)\n",
					"  Transfer tokens to another bot user instantly with no fees, or send to an external address. Use @username, user ID, juno1..., or osmo1... with cac.",
				]),
			},
			{
				key: "wallet:treasury",
				title: "Game Treasury",
				roles: ALL_ROLES,
				content: fmt([
					bold("Game Treasury"),
					"\n\n",
					"/fundtreasury <amount>\n",
					"  Transfer JUNO from your balance to the game treasury to support game payouts.\n\n",
					"/fundtreasury deposit\n",
					"  Get external deposit instructions for the game treasury.",
				]),
			},
		],
	},
	{
		key: "shared",
		title: "Shared Accounts",
		roles: ALL_ROLES,
		children: [
			{
				key: "shared:view",
				title: "View",
				roles: ALL_ROLES,
				content: fmt([
					bold("View"),
					"\n\n",
					"/myshared\n",
					"  List all shared accounts you have access to and your permission level (view, spend, admin) for each.\n\n",
					"/sharedbalance <name>\n",
					"  Check the current balance of a shared account. Requires at least view permissions.\n\n",
					"/sharedinfo <name>\n",
					"  View detailed info about a shared account including all members and their permissions.\n\n",
					"/sharedhistory <name> [limit]\n",
					"  View transaction history for a shared account. Requires at least view permissions.",
				]),
			},
			{
				key: "shared:operate",
				title: "Send & Deposit",
				roles: ALL_ROLES,
				content: fmt([
					bold("Send & Deposit"),
					"\n\n",
					"/sharedsend <name> <@username|user_id> <amount> [description]\n",
					"  Send JUNO from a shared account to another bot user. Requires spend or admin permissions and respects spending limits.\n\n",
					"/shareddeposit <name> <amount>\n",
					"  Move JUNO from your own balance into a shared account you can access.",
				]),
			},
			{
				key: "shared:manage",
				title: "Manage",
				roles: ALL_ROLES,
				content: fmt([
					bold("Manage"),
					"\n\n",
					"Management commands require admin permission on the target account.\n\n",
					"/grantaccess <account_name> <@username|user_id> <level> [spend_limit]\n",
					"  Grant another user access to a shared account. Levels: view, spend, admin. Optional spend limit supported.\n\n",
					"/revokeaccess <account_name> <@username|user_id>\n",
					"  Remove a user's access to a shared account.\n\n",
					"/updateaccess <account_name> <@username|user_id> <level> [spend_limit]\n",
					"  Update a user's permission level on a shared account.\n\n",
					"/deleteshared <name>\n",
					"  Delete an empty shared account.",
				]),
			},
		],
	},
	{
		key: "user",
		title: "User",
		roles: ALL_ROLES,
		children: [
			{
				key: "user:profile",
				title: "Profile & Status",
				roles: ALL_ROLES,
				content: fmt([
					bold("Profile & Status"),
					"\n\n",
					"/mystatus\n",
					"  View your role, warnings, jail status and bail amount, and activity statistics.\n\n",
					"/jails\n",
					"  View all currently jailed users, their jail duration, remaining time, and bail amounts.\n\n",
					"/violations\n",
					"  View your violation history.",
				]),
			},
			{
				key: "user:jailed",
				title: "Jailed?",
				roles: ALL_ROLES,
				content: fmt([
					bold("Jailed? (Bail)"),
					"\n\n",
					"A jail means you owe a bail in JUNO. Pay the exact amount, with the Jailing ID in the transaction MEMO, then verify to be released.\n\n",
					"/mystatus\n",
					"  See your jail status, time remaining, and the exact bail you owe.\n\n",
					"/paybail <@username|userId>\n",
					"  Get your Jailing ID, the bail amount, and the address to send JUNO to. Put the Jailing ID in the transaction memo. Reply to a jailed user's group message to pay for someone else.\n\n",
					"/verifybail <txhash>\n",
					"  After paying, verify the transaction to be released. The memo must contain a valid Jailing ID.\n\n",
					"/bailhelp\n",
					"  DM the bot for complete bail payment and verification details.\n\n",
					bold("Legacy fine commands (aliases of the bail flow):"),
					"\n",
					"/payfine, /payfines\n",
					"  Show the same bail instructions.\n\n",
					"/verifypayment <txhash>\n",
					"  Same as /verifybail <txhash>.",
				]),
			},
			{
				key: "user:restrictions",
				title: "Restrictions (View)",
				roles: ALL_ROLES,
				content: fmt([
					bold("Restrictions (View)"),
					"\n\n",
					"/viewwhitelist\n",
					"  Display all users on the whitelist who are exempt from certain automated restrictions.\n\n",
					"/viewactions\n",
					"  View all currently active global restrictions (no stickers, no URLs, etc) applied to the chat.",
				]),
			},
			{
				key: "user:ratelimits",
				title: "Message Rate Limits",
				roles: ALL_ROLES,
				content: fmt([
					bold("Message Rate Limits"),
					"\n\n",
					"/ratelimit [user]\n",
					"  View your 15-minute, 1-hour, and 24-hour character usage, including one-period rollover capacity. Admins and owners may pass a user to view another user's usage.\n\n",
					"/ratelimits\n",
					"  Explain rate-limit windows, rollover, enforcement, and paid resets.\n\n",
					"/ratelimitreset [user] <15m|1h|24h>\n",
					"  Purchase a JUNO reset for one usage window. Reply to the instructions with the transaction hash or send it in a DM.\n\n",
					"/verifyratelimitreset <txhash>\n",
					"  Verify the latest purchased rate-limit reset by transaction hash.",
				]),
			},
			{
				key: "user:stickers",
				title: "Stickers",
				roles: ALL_ROLES,
				content: fmt([
					bold("Stickers"),
					"\n\n",
					"/cac\n",
					"  Send the first sticker from the CACGifs pack.\n\n",
					"/sendsticker [name]\n",
					"  Send a sticker from the CACGifs pack by name (currently only 'first' is configured; /sendsticker first sends the same sticker as /cac).\n\n",
					"/getsticker\n",
					"  Reply to any sticker to get its file_id for bot configuration.",
				]),
			},
		],
	},
	{
		key: "giveaways",
		title: "Giveaways",
		roles: ALL_ROLES,
		content: fmt([
			bold("Giveaway Commands"),
			"\n\n",
			"/giveaway <amount>\n",
			"  Create an open giveaway funded from your balance. After entering the amount, you will select how many slots (10, 25, 50, or 100) to split it into. Each user can claim one slot.\n\n",
			"/cancelgiveaway [id]\n",
			"  Cancel an active giveaway you created. Unclaimed funds are returned to your balance. Without an ID, shows your active giveaways.\n\n",
			bold("How Giveaways Work:"),
			"\n",
			"  - Funds are debited from your balance into escrow\n",
			"  - A message with a Claim button appears in chat\n",
			"  - Users click Claim to receive their share (one claim per user)\n",
			"  - When all slots are claimed, the giveaway completes\n",
			"  - Owners and admins can fund from the treasury instead\n",
			"  - Cancel anytime to reclaim unclaimed funds",
		]),
	},
	{
		key: "games",
		title: "Games",
		roles: ALL_ROLES,
		children: [
			{
				key: "games:roll",
				title: "Roll",
				roles: ALL_ROLES,
				content: fmt([
					bold("Roll Game"),
					"\n\n",
					"/roll <amount>\n",
					"  Roll a 9-digit number. If the last 2+ digits match (dubs), you win 9x profit!\n\n",
					"/rollstats\n",
					"  View your personal gambling statistics including total rolls, wagered, won, and net profit.\n\n",
					"/rollodds\n",
					"  View detailed game rules, win probabilities, and how the random number generation works.\n\n",
					bold("Match Types:"),
					"\n",
					"  - Dubs (2 match): 10% chance\n",
					"  - Trips (3 match): 1% chance\n",
					"  - Quads (4 match): 0.1% chance\n",
					"  - Higher matches: increasingly rare",
				]),
			},
			{
				key: "games:duel",
				title: "Duel",
				roles: ALL_ROLES,
				content: fmt([
					bold("Duel Game"),
					"\n\n",
					"/duel <@username|userId> <amount>\n",
					"  Challenge another user to a 1v1 wager. Both players put up the same amount and winner takes all. After the challenge is accepted, pick a loser penalty for the round.\n\n",
					"/duelstats\n",
					"  View your duel statistics including wins, losses, and profit.\n\n",
					"/duelhistory [limit]\n",
					"  View your recent completed duels with outcomes and wagers. Optional limit defaults to 10 and caps at 20.\n\n",
					"/duelcancel\n",
					"  Cancel your pending outgoing duel challenge before it is accepted.\n\n",
					bold("Rules:"),
					"\n",
					"  - Bet limits: 0.1 - 50 JUNO\n",
					"  - Both players must have sufficient balance\n",
					"  - Pending duels expire after 5 minutes\n",
					"  - You cannot duel yourself\n",
					"  - Winner takes the full pot (2x bet amount)\n\n",
					bold("Loser Penalties:"),
					"\n",
					"  - No Penalty: nothing happens\n",
					"  - Jail (1 hour): loser is jailed\n",
					"  - Muted (30 minutes): loser cannot send messages\n",
					"  - No Stickers (1 hour): loser cannot send stickers\n",
					"  - No Media (1 hour): loser cannot send photos and media\n",
					"  - No GIFs (1 hour): loser cannot send GIFs\n",
					"  - No Forwarding (1 hour): loser cannot forward messages",
				]),
			},
		],
	},
	{
		key: "elevated",
		title: "Elevated",
		roles: ELEVATED_ROLES,
		children: [
			{
				key: "elevated:shared",
				title: "Shared Accounts",
				roles: ELEVATED_ROLES,
				content: fmt([
					bold("Shared Accounts"),
					"\n\n",
					"/createshared <name> <display_name> [description]\n",
					"  Create a new shared account that multiple users can access. Quote multi-word display names or descriptions. You become the initial admin with full permissions.\n\n",
					"Elevated has no moderation or administrative command access. Moderation, lists, roles, and system views are admin-only.",
				]),
			},
		],
	},
	{
		key: "admin",
		title: "Admin",
		roles: ADMIN_ROLES,
		children: [
			{
				key: "admin:moderation",
				title: "Moderation",
				roles: ADMIN_ROLES,
				content: fmt([
					bold("Moderation"),
					"\n\n",
					"/viewmutes (or /mutes)\n",
					"  List every active mute and jail, with a one-click Unmute button per user.\n\n",
					"/unmute <@username|userId>\n",
					"  Clear every mute kind (rate limit, flood, jail, cooldown, restriction, reaction spam, duel) and restore chat permissions.\n\n",
					"/jailstats [@user|userId]\n",
					"  View active jail status, or pass a user to inspect that user's current jail state and recent jail history.\n\n",
					"/jail <@username|userId> <minutes> (or /silence)\n",
					"  Jail a user by removing chat permissions for the specified duration. Bail is a fixed 69.420 JUNO.\n\n",
					"/payallfines <@username|userId>\n",
					"  Release a jailed user by covering their bail from the system reserve.\n\n",
					"/unjail <@username|userId> (or /unsilence)\n",
					"  Immediately release a jailed user and restore their chat permissions.\n\n",
					"/warn <@username|userId> <reason>\n",
					"  Issue a formal warning to a user. Increments warning count and creates a violation record.",
				]),
			},
			{
				key: "admin:roles",
				title: "Role Management",
				roles: ADMIN_ROLES,
				content: fmt([
					bold("Role Management"),
					"\n\n",
					"/elevate <@username|userId>\n",
					"  Promote a user from 'pleb' to 'elevated' role.\n\n",
					"/revoke <@username|userId>\n",
					"  Demote an elevated user back to 'pleb' role.\n\n",
					"/listadmins\n",
					"  View all users with elevated, admin, or owner roles.",
				]),
			},
			{
				key: "admin:restrictions",
				title: "Restrictions",
				roles: ADMIN_ROLES,
				content: fmt([
					bold("Restrictions"),
					"\n\n",
					"/addrestriction <@username|userId> <type> [action] [until] [severity] [threshold] [jailDuration]\n",
					"  Add a content restriction. Supports @username, userId, or reply-to-message.\n",
					"  Types: no_stickers, no_urls, no_media, no_photos, no_videos, no_documents, no_gifs, no_specific_gif (banned gif), no_voice, no_forwarding, regex_block, random_delete.\n",
					"  banned gif uses [action] as the GIF's file_unique_id (or just use /bangif).\n",
					"  random_delete uses [action] as a chance like 10%, 25, 0.1, or default.\n",
					"  Severity: delete (default), mute, jail. Auto-escalation after threshold (default 5) violations; auto-jails use a 69.420 JUNO bail amount.\n\n",
					"/listrestrictions <@username|userId>\n",
					"  View active restrictions for a user. Each row has a Remove button.\n\n",
					"/removerestriction <@username|userId> [type]\n",
					"  Remove one restriction, or omit [type] to remove them all.\n\n",
					"/clearrestrictions <@username|userId>\n",
					"  Remove all content restrictions from a user.\n\n",
					"/bangif [@username|userId] [gif_id] [-g]\n",
					"  Ban a GIF. Reply to a GIF to ban it for its author, or pass a user + id. Add -g to ban it for everyone.\n\n",
					"/getgifid\n",
					"  Reply to a GIF to get its file_unique_id.\n\n",
					"/regexhelp\n",
					"  Display regex pattern examples for text blocking.\n\n",
					"/addaction <type> [action]\n",
					"  Add a global restriction that applies to all non-exempt users.\n\n",
					"/removeaction [type] [action]\n",
					"  Remove a global restriction. Without arguments it shows a Remove button per stored action.",
				]),
			},
			{
				key: "admin:ratelimits",
				title: "Rate Limits",
				roles: ADMIN_ROLES,
				content: fmt([
					bold("Rate Limits"),
					"\n\n",
					"/listratelimits\n",
					"  List every user with an active rate limit and how much of each window remains. Each row has Reset usage and Clear config buttons.\n\n",
					"/setratelimit <user> <15m_chars>\n",
					"  Configure a user's base limit; 1-hour is 2x and 24-hour is 8x the base. One period of unused capacity rolls over without compounding. Changing an existing limit resets accumulated counts. Emoji count as 2 characters, stickers as 5, and a shared image or file as 25.\n\n",
					"/clearratelimit <user>\n",
					"  Remove a user's character rate limit.\n\n",
					"/resetratelimit <user>\n",
					"  Clear a user's accumulated rate-limit usage and any active rate-limit mute without changing their configured limits.",
				]),
			},
			{
				key: "admin:whitelist",
				title: "Whitelist",
				roles: ADMIN_ROLES,
				content: fmt([
					bold("Whitelist"),
					"\n\n",
					"/addwhitelist <@username|userId> and /removewhitelist <@username|userId>\n",
					"  Manage whitelist entries (exempt from automated restrictions). /viewwhitelist shows a Remove button per entry.",
				]),
			},
			{
				key: "admin:shared",
				title: "Shared Accounts",
				roles: ADMIN_ROLES,
				content: fmt([
					bold("Shared Accounts"),
					"\n\n",
					"/listshared\n",
					"  View all shared accounts in the system, their balances, and admin information.",
				]),
			},
			{
				key: "admin:treasury",
				title: "Game Treasury",
				roles: ADMIN_ROLES,
				content: fmt([
					bold("Game Treasury"),
					"\n\n",
					"/treasurybalance (or /gamebalance)\n",
					"  Check the current game treasury balance available for payouts.\n\n",
					"/contributetreasury <amount>\n",
					"  Contribute JUNO from your balance to the game treasury. Helps fund game payouts like /roll wins.",
				]),
			},
			{
				key: "admin:deposits",
				title: "Deposit Recovery",
				roles: ADMIN_ROLES,
				content: fmt([
					bold("Deposit Recovery"),
					"\n\n",
					"/processdeposit <txhash> [userId|@username]\n",
					"  Recover or allocate any deposit. The memo user is credited by default; pass a target to allocate an unclaimed (non-designated) deposit.",
				]),
			},
			{
				key: "admin:patterns",
				title: "Spam & Identity Patterns",
				roles: ADMIN_ROLES,
				content: fmt([
					bold("Spam & Identity Patterns"),
					"\n\n",
					"/listspamreacts\n",
					"  View all active custom spam-reaction profile patterns plus the always-on built-ins.\n\n",
					"/spamreacthelp\n",
					"  Display the field, pattern, and testing guide for spam-reaction matching.\n\n",
					"/listidentityblocks\n",
					"  View active name and username block patterns plus the always-on built-ins.\n\n",
					"/identityblockhelp\n",
					"  Display the field, pattern, and testing guide for identity-block matching.",
				]),
			},
		],
	},
	{
		key: "owner",
		title: "Owner",
		roles: OWNER_ROLES,
		children: [
			{
				key: "owner:roles",
				title: "Role Management",
				roles: OWNER_ROLES,
				content: fmt([
					bold("Role Management"),
					"\n\n",
					"/makeadmin <@username|userId>\n",
					"  Promote a user to admin role with full moderation powers.\n\n",
					"/grantowner <@username|userId>\n",
					"  Grant owner role to another user. Full system access.\n\n",
					"/setowner\n",
					"  Register the caller as an owner when their Telegram ID is already configured in OWNER_ID/OWNER_IDs.",
				]),
			},
			{
				key: "owner:treasury",
				title: "Treasury",
				roles: OWNER_ROLES,
				content: fmt([
					bold("Treasury"),
					"\n\n",
					"/treasury\n",
					"  View treasury and ledger status with on-chain balance.\n\n",
					"/botbalance\n",
					"  Check the bot's on-chain wallet balance.\n\n",
					"/reconcile\n",
					"  Trigger balance reconciliation between ledger and on-chain wallet.\n\n",
					"/adjustbalance <amount> <debit|credit> [reason]\n",
					"  Adjust the bot treasury balance to correct ledger discrepancies found by /reconcile. Debit reduces, credit increases the internal total.\n\n",
					"/junoprice\n",
					"  Check the current JUNO price.",
				]),
			},
			{
				key: "owner:gametreasury",
				title: "Game Treasury",
				roles: OWNER_ROLES,
				content: fmt([
					bold("Game Treasury Management"),
					"\n\n",
					"/withdrawtreasury <amount>\n",
					"  Withdraw JUNO from the game treasury to your balance.\n\n",
					"/treasurytransfer <@user|userId> <amount>\n",
					"  Send JUNO from the game treasury to a specific user's balance.\n\n",
					"/treasurywithdraw <amount> <juno1...address>\n",
					"  Withdraw JUNO from the game treasury directly to an external Juno address.\n\n",
					"/treasuryreserve <amount> <to|from>\n",
					"  Move JUNO between the game treasury and the system reserve account. Use 'to' (treasury -> reserve) or 'from' (reserve -> treasury).\n\n",
					"/treasurydetails\n",
					"  View full treasury details: on-chain address and balance, internal ledger balances, and recent treasury transactions.",
				]),
			},
			{
				key: "owner:stats",
				title: "Statistics",
				roles: OWNER_ROLES,
				content: fmt([
					bold("Statistics"),
					"\n\n",
					"/stats\n",
					"  View comprehensive bot statistics.\n\n",
					"/walletstats\n",
					"  View detailed wallet and transaction statistics.",
				]),
			},
			{
				key: "owner:deposits",
				title: "Deposit Recovery",
				roles: OWNER_ROLES,
				content: fmt([
					bold("Deposit Recovery"),
					"\n\n",
					"/processdeposit <txhash> [userId|@username]\n",
					"  Recover or allocate any deposit: the memo user by default, or a target user for a non-designated (unclaimed) deposit.",
				]),
			},
			{
				key: "owner:moderation",
				title: "Moderation",
				roles: OWNER_ROLES,
				content: fmt([
					bold("Moderation"),
					"\n\n",
					"/clearviolations <@username|userId>\n",
					"  Clear all violations for a user and reset their warning count.\n\n",
					"/crawlidentities [count|reset]\n",
					"  Probe known group members missing a username and record their current Telegram profile (default 100, max 1000). Use reset to start a fresh pass. Also runs automatically in the background.",
				]),
			},
			{
				key: "owner:patterns",
				title: "Spam & Identity Block Patterns",
				roles: OWNER_ROLES,
				content: fmt([
					bold("Spam & Identity Block Patterns"),
					"\n\n",
					"Patterns matched against profiles of users who react to messages. Matching users are jailed.\n\n",
					"/addspamreact [pattern] [bio|channel|both]\n",
					"  Add a spam reaction pattern. No args for interactive mode.\n\n",
					"/removespamreact <id>\n",
					"  Remove a pattern by its ID.\n\n",
					"/testspamreact <pattern> <sample>\n",
					"  Test a pattern against sample text without saving.\n\n",
					"/listspamreacts\n",
					"  View all active custom patterns.\n\n",
					"/spamreacthelp\n",
					"  Detailed guide with examples.\n\n",
					"Patterns matched against first name, last name, full display name, and username. Matching non-admin users are jailed.\n\n",
					"/addidentityblock <pattern> [name|username|both]\n",
					"  Add an identity block pattern for join, message, and chat-member checks.\n\n",
					"/removeidentityblock <id>\n",
					"  Remove an identity block pattern by its ID.\n\n",
					"/testidentityblock <pattern> <sample>\n",
					"  Test an identity block pattern against sample text without saving.\n\n",
					"/listidentityblocks\n",
					"  View all active identity block patterns.\n\n",
					"/identityblockhelp\n",
					"  Detailed guide with examples.",
				]),
			},
		],
	},
];
