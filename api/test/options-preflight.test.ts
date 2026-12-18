import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/http.js";
import { DocumentService } from "../src/documentService.js";
import { HouseholdService } from "../src/householdService.js";
import { MemoryRepository } from "./memoryRepository.js";

describe("OPTIONS preflight handling", () => {
  it("returns 204 No Content with CORS headers for OPTIONS requests without authentication", async () => {
    const repository = new MemoryRepository();
    const service = new HouseholdService(
      repository,
      { getSecret: async () => "test-hmac-key" },
      { sendInvitation: async () => {} },
      { publicBaseUrl: "https://test.example.test" },
    );
    const documents = new DocumentService(
      repository,
      service,
      {
        createUploadPost: async () => ({
          url: "https://bucket.example.test/",
          fields: {},
        }),
        headObject: async () => undefined,
        createDownloadUrl: async () => "",
        deleteObject: async () => {},
      },
      { maxSizeBytes: 10 * 1024 * 1024 },
    );

    const event: APIGatewayProxyEventV2 = {
      version: "2.0",
      routeKey: "OPTIONS /v1/{proxy+}",
      rawPath: "/v1/me",
      rawQueryString: "",
      headers: {
        origin: "https://drkoujojzbhjw.cloudfront.net",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization,content-type",
      },
      requestContext: {
        accountId: "test-account",
        apiId: "test-api",
        domainName: "api.execute-api.test",
        domainPrefix: "api",
        http: {
          method: "OPTIONS",
          path: "/v1/me",
          protocol: "HTTP/1.1",
          sourceIp: "127.0.0.1",
          userAgent: "test",
        },
        requestId: "test-request-id",
        routeKey: "OPTIONS /v1/{proxy+}",
        stage: "$default",
        time: "01/Jan/2026:00:00:00 +0000",
        timeEpoch: 1735689600000,
      },
      isBase64Encoded: false,
    };

    const response = await handleRequest(event, { households: service, documents });

    expect(response.statusCode).toBe(204);
    expect(response.body).toBeUndefined();
    expect(response.headers?.["access-control-allow-origin"]).toBe(
      "https://drkoujojzbhjw.cloudfront.net"
    );
    expect(response.headers?.["access-control-allow-methods"]).toBe("DELETE,GET,OPTIONS,PATCH,POST");
    expect(response.headers?.["access-control-allow-headers"]).toBe("authorization,content-type");
    expect(response.headers?.["access-control-max-age"]).toBe("600");
    expect(response.headers?.["x-request-id"]).toBe("test-request-id");
  });

  it("bypasses JWT authorization for OPTIONS preflight requests", async () => {
    const repository = new MemoryRepository();
    const service = new HouseholdService(
      repository,
      { getSecret: async () => "test-hmac-key" },
      { sendInvitation: async () => {} },
      { publicBaseUrl: "https://test.example.test" },
    );
    const documents = new DocumentService(
      repository,
      service,
      {
        createUploadPost: async () => ({
          url: "https://bucket.example.test/",
          fields: {},
        }),
        headObject: async () => undefined,
        createDownloadUrl: async () => "",
        deleteObject: async () => {},
      },
      { maxSizeBytes: 10 * 1024 * 1024 },
    );

    // No authorization header, no JWT claims
    const event: APIGatewayProxyEventV2 = {
      version: "2.0",
      routeKey: "OPTIONS /v1/{proxy+}",
      rawPath: "/v1/households/test-household",
      rawQueryString: "",
      headers: {
        origin: "https://drkoujojzbhjw.cloudfront.net",
      },
      requestContext: {
        accountId: "test-account",
        apiId: "test-api",
        domainName: "api.execute-api.test",
        domainPrefix: "api",
        http: {
          method: "OPTIONS",
          path: "/v1/households/test-household",
          protocol: "HTTP/1.1",
          sourceIp: "127.0.0.1",
          userAgent: "test",
        },
        requestId: "test-request-id-2",
        routeKey: "OPTIONS /v1/{proxy+}",
        stage: "$default",
        time: "01/Jan/2026:00:00:00 +0000",
        timeEpoch: 1735689600000,
        // No authorizer/JWT claims
      },
      isBase64Encoded: false,
    };

    const response = await handleRequest(event, { households: service, documents });

    expect(response.statusCode).toBe(204);
    expect(response.headers?.["access-control-allow-origin"]).toBe(
      "https://drkoujojzbhjw.cloudfront.net"
    );
  });
});
