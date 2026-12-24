      {
        name: "getExchangeFreeBusy",
        group: "calendar", crud: "read",
        title: "Get Exchange Free/Busy",
        description: "Query one colleague or room via this Owl account's primary calendar for up to 31 days. Only provider-reported intervals. Gaps and empty results do not confirm availability or a valid address.",
        inputSchema: {
          type: "object", additionalProperties: false,
          properties: {
            accountId: { type: "string", minLength: 1 },
            email: { type: "string", minLength: 3, maxLength: 254 },
            startDate: { type: "string", description: "ISO timestamp with Z or explicit UTC offset" },
            endDate: { type: "string", description: "Exclusive ISO timestamp with Z or explicit UTC offset" },
          },
          required: ["accountId", "email", "startDate", "endDate"],
        },
      },
      {
        name: "searchExchangeDirectory",
        group: "contacts", crud: "read",
        title: "Search Exchange Directory",
        description: "Look up people or room names using Owl's downloaded GAL or the secure Thunderbird GAL search provider for the account domain. Results do not establish resource type. Remote searches send the query to the provider.",
        inputSchema: {
          type: "object", additionalProperties: false,
          properties: {
            accountId: { type: "string", minLength: 1 },
            query: { type: "string", minLength: 2, maxLength: 100 },
            maxResults: { type: "integer", minimum: 1, maximum: 100, default: 20 },
          },
          required: ["accountId", "query"],
        },
      },
      {
        name: "listExchangeSharedMailboxes",
        group: "folders", crud: "read",
        title: "List Exchange Shared Mailboxes",
        description: "List shared mailbox roots already present in this Owl account's local folder tree. No permission checks against the server or discovery of unmounted mailboxes.",
        inputSchema: {
          type: "object", additionalProperties: false,
          properties: { accountId: { type: "string", minLength: 1 } },
          required: ["accountId"],
        },
      },
