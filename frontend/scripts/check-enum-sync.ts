import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

interface CheckResult {
  passed: boolean;
  enumName: string;
  phpCases: string[];
  tsCases: string[];
  missingInTs: string[];
  extraInTs: string[];
}

interface EnumGroup {
  backendDir: string;
  tsFile: string;
  enums: Record<string, string>; // PHP enum name => TS union type name
  // PHP enum name => TS const array name (runtime guards / filter
  // options). Checked too so they cannot go stale like the audit
  // type guards did (41/74 actions).
  constArrays?: Record<string, string>;
}

const ENUM_GROUPS: EnumGroup[] = [
  {
    backendDir: join(process.cwd(), '../backend/app/Features/Compliance/Enums'),
    tsFile: join(process.cwd(), 'src/features/compliance/types/audit.ts'),
    enums: {
      AuditLogAction: 'AuditLogAction',
      AuditLogTargetType: 'AuditLogTargetType',
      AuditLogStatus: 'AuditLogStatus',
      ComplianceClassification: 'ComplianceClassification',
    },
    constArrays: {
      AuditLogAction: 'AUDIT_LOG_ACTIONS',
      AuditLogTargetType: 'AUDIT_LOG_TARGET_TYPES',
      AuditLogStatus: 'AUDIT_LOG_STATUSES',
      ComplianceClassification: 'COMPLIANCE_CLASSIFICATIONS',
    },
  },
  {
    backendDir: join(process.cwd(), '../backend/app/Features/admin/Enums'),
    tsFile: join(process.cwd(), 'src/features/admin/types/admin.types.ts'),
    enums: {
      UserRole: 'UserRole',
      UserStatus: 'UserStatus',
      EventStatus: 'EventStatus',
      SettingCategory: 'SettingCategory',
      SettingValueType: 'SettingValueType',
    },
  },
  {
    backendDir: join(process.cwd(), '../backend/app/Features/Payment/Enums'),
    tsFile: join(process.cwd(), 'src/features/admin/types/admin.types.ts'),
    enums: {
      PaymentStatus: 'PaymentStatus',
    },
  },
  {
    backendDir: join(process.cwd(), '../backend/app/Features/Payment/Enums'),
    tsFile: join(process.cwd(), 'src/features/payment/types/payment.ts'),
    enums: {
      PaymentGateway: 'PaymentGateway',
      PaymentMethodType: 'PaymentMethodType',
      PaymentMethodStatus: 'PaymentMethodStatus',
      ConnectStatus: 'ConnectStatus',
    },
  },
  {
    backendDir: join(process.cwd(), '../backend/app/Features/Payouts/Enums'),
    tsFile: join(process.cwd(), 'src/features/admin/types/admin.types.ts'),
    enums: {
      PayoutStatus: 'PayoutStatus',
    },
  },
  {
    backendDir: join(process.cwd(), '../backend/app/Features/Compliance/Enums'),
    tsFile: join(process.cwd(), 'src/features/admin/types/admin.types.ts'),
    enums: {
      AuditLogTargetType: 'TargetType',
    },
  },
  {
    backendDir: join(process.cwd(), '../backend/app/Features/Refunds/Enums'),
    tsFile: join(process.cwd(), 'src/features/refunds/types/enums.ts'),
    enums: {
      RefundStatusEnum: 'RefundStatus',
      RefundReasonEnum: 'RefundReason',
      RefundMethodEnum: 'RefundMethod',
      RefundAppealStatusEnum: 'AppealStatus',
    },
  },
  {
    backendDir: join(process.cwd(), '../backend/app/Features/ApiKeys/Enums'),
    tsFile: join(process.cwd(), 'src/features/developer/types/index.ts'),
    enums: {
      ApiKeyScope: 'ApiKeyScope',
      WebhookEvent: 'WebhookEvent',
      WebhookStatus: 'WebhookStatus',
      DeliveryStatus: 'DeliveryStatus',
    },
    constArrays: {
      ApiKeyScope: 'API_KEY_SCOPES',
      WebhookEvent: 'WEBHOOK_EVENTS',
      WebhookStatus: 'WEBHOOK_STATUSES',
      DeliveryStatus: 'DELIVERY_STATUSES',
    },
  },
];

function extractPhpEnumCases(filePath: string): string[] {
  const content = readFileSync(filePath, 'utf-8');
  const cases: string[] = [];

  const caseRegex = /case\s+\w+\s*=\s*['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;

  while ((match = caseRegex.exec(content)) !== null) {
    cases.push(match[1]);
  }

  return cases;
}

function extractTsUnionCases(tsContent: string, typeName: string): string[] {
  const cases: string[] = [];

  // Match union type definitions: type Foo = 'a' | 'b' | 'c';
  const unionRegex = new RegExp(`export\\s+type\\s+${typeName}\\s*=\\s*([^;]+);`, 's');
  const unionMatch = unionRegex.exec(tsContent);

  if (!unionMatch) {
    return cases;
  }

  const unionBody = unionMatch[1];
  const stringLiteralRegex = /['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;

  while ((match = stringLiteralRegex.exec(unionBody)) !== null) {
    cases.push(match[1]);
  }

  return cases;
}

function extractTsConstArrayCases(tsContent: string, constName: string): string[] {
  const cases: string[] = [];
  const arrayRegex = new RegExp(
    `export\\s+const\\s+${constName}[^=]*=\\s*\\[([^\\]]*)\\]`,
    's',
  );
  const arrayMatch = arrayRegex.exec(tsContent);
  if (!arrayMatch) {
    return cases;
  }
  const stringLiteralRegex = /['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = stringLiteralRegex.exec(arrayMatch[1])) !== null) {
    cases.push(match[1]);
  }
  return cases;
}

function checkEnumSync(): CheckResult[] {
  const results: CheckResult[] = [];

  for (const group of ENUM_GROUPS) {
    const tsContent = readFileSync(group.tsFile, 'utf-8');
    const phpFiles = readdirSync(group.backendDir)
      .filter((file) => file.endsWith('.php'))
      .map((file) => join(group.backendDir, file));

    for (const [phpEnumName, tsTypeName] of Object.entries(group.enums)) {
      const phpFile = phpFiles.find((f) => f.endsWith(`${phpEnumName}.php`));

      if (!phpFile) {
        console.error(`Missing PHP enum file for: ${phpEnumName}`);
        process.exit(1);
      }

      const phpCases = extractPhpEnumCases(phpFile);
      const tsCases = extractTsUnionCases(tsContent, tsTypeName);

      const missingInTs = phpCases.filter((c) => !tsCases.includes(c));
      const extraInTs = tsCases.filter((c) => !phpCases.includes(c));

      results.push({
        passed: missingInTs.length === 0 && extraInTs.length === 0,
        enumName: phpEnumName,
        phpCases,
        tsCases,
        missingInTs,
        extraInTs,
      });
    }

    for (const [phpEnumName, constName] of Object.entries(group.constArrays ?? {})) {
      const phpFile = phpFiles.find((f) => f.endsWith(`${phpEnumName}.php`));
      if (!phpFile) {
        console.error(`Missing PHP enum file for: ${phpEnumName}`);
        process.exit(1);
      }
      const phpCases = extractPhpEnumCases(phpFile);
      const tsCases = extractTsConstArrayCases(tsContent, constName);
      const missingInTs = phpCases.filter((c) => !tsCases.includes(c));
      const extraInTs = tsCases.filter((c) => !phpCases.includes(c));
      results.push({
        passed: missingInTs.length === 0 && extraInTs.length === 0,
        enumName: `${phpEnumName} (${constName})`,
        phpCases,
        tsCases,
        missingInTs,
        extraInTs,
      });
    }
  }

  return results;
}

function main(): void {
  const results = checkEnumSync();
  let hasErrors = false;

  for (const result of results) {
    console.log(`\nChecking ${result.enumName}:`);

    if (result.passed) {
      console.log(`  ✅ ${result.phpCases.length} cases match between PHP and TypeScript`);
      continue;
    }

    hasErrors = true;

    if (result.missingInTs.length > 0) {
      console.log(`  ❌ Missing in TypeScript (${result.missingInTs.length}):`);
      for (const missing of result.missingInTs) {
        console.log(`     - '${missing}'`);
      }
    }

    if (result.extraInTs.length > 0) {
      console.log(`  ⚠️  Extra in TypeScript (${result.extraInTs.length}):`);
      for (const extra of result.extraInTs) {
        console.log(`     - '${extra}'`);
      }
    }
  }

  if (hasErrors) {
    console.log('\n❌ Enum sync check failed. Update TypeScript unions to match PHP enum cases.');
    process.exit(1);
  }

  console.log('\n✅ All enum types are in sync.');
  process.exit(0);
}

main();
