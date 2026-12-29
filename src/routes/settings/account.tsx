import { createFileRoute } from "@tanstack/react-router";
import { buttonVariants, cn, Field, FieldLabel } from "@viktorbarzin/ui";
import { ModeSwitch } from "@viktorbarzin/ui/mode";
import { SettingsSection } from "@viktorbarzin/ui/patterns";

import { DeleteAccount } from "#/components/account";

/**
 * Settings, Account: who is signed in and sign-out (the phone has no
 * sidebar), the colour mode (light, dark or the device's, remembered in this
 * browser), and deleting the account (`account.delete`).
 */
export const Route = createFileRoute("/settings/account")({
	component: AccountPage,
});

function AccountPage() {
	const { shell } = Route.useRouteContext();
	return (
		<div className="flex flex-col gap-5">
			<SettingsSection title="Signed in" description={shell.username}>
				{shell.signOutUrl ? (
					<a
						href={shell.signOutUrl}
						className={cn(
							buttonVariants({ variant: "outline" }),
							"self-start max-md:min-h-11",
						)}
					>
						Sign out
					</a>
				) : null}
			</SettingsSection>
			<SettingsSection title="Appearance">
				<Field orientation="horizontal">
					<FieldLabel>Colour mode</FieldLabel>
					<ModeSwitch />
				</Field>
			</SettingsSection>
			<DeleteAccount />
		</div>
	);
}
