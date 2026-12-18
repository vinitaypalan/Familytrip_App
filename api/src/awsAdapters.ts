import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { EmailKeyProvider, InvitationMailer } from "./repository.js";

export class SecretsManagerEmailKeyProvider implements EmailKeyProvider {
  private cachedSecret: string | undefined;

  constructor(
    private readonly client: SecretsManagerClient,
    private readonly secretArn: string,
  ) {}

  async getSecret(): Promise<string> {
    if (this.cachedSecret) {
      return this.cachedSecret;
    }
    const result = await this.client.send(new GetSecretValueCommand({ SecretId: this.secretArn }));
    if (!result.SecretString) {
      throw new Error("Invitation email key is not available.");
    }
    let value: unknown;
    try {
      value = JSON.parse(result.SecretString);
    } catch {
      throw new Error("Invitation email key has an invalid format.");
    }
    if (typeof value !== "object" || value === null || !("key" in value) ||
        typeof value.key !== "string" || value.key.length < 32) {
      throw new Error("Invitation email key has an invalid format.");
    }
    this.cachedSecret = value.key;
    return this.cachedSecret;
  }
}

export class SesInvitationMailer implements InvitationMailer {
  constructor(
    private readonly client: SESv2Client,
    private readonly fromEmail: string,
    private readonly senderIdentityArn: string,
  ) {}

  async sendInvitation(recipientEmail: string, householdName: string, invitationUrl: string): Promise<void> {
    await this.client.send(new SendEmailCommand({
      FromEmailAddress: this.fromEmail,
      FromEmailAddressIdentityArn: this.senderIdentityArn,
      Destination: { ToAddresses: [recipientEmail] },
      Content: {
        Simple: {
          Subject: { Data: "You have a FamilyTrip invitation", Charset: "UTF-8" },
          Body: {
            Text: {
              Data: `You have been invited to join ${householdName} on FamilyTrip.\n\nAccept the invitation:\n${invitationUrl}\n\nThis invitation expires in seven days. If you were not expecting it, you can ignore this email.`,
              Charset: "UTF-8",
            },
          },
        },
      },
    }));
  }
}
