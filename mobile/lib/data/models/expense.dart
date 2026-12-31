import 'dart:typed_data';

import '../../core/utils/formatters.dart';
import '../../core/utils/json.dart';

class Expense {
  Expense({
    required this.id,
    required this.companyId,
    required this.description,
    required this.amountPence,
    this.currency,
    this.originalAmountMinor,
    this.amountFormatted,
    required this.category,
    required this.expenseDate,
    required this.status,
    required this.billable,
    this.vatRate = 0,
    this.taxCode,
    this.taxCodeLabel,
    this.vatPence = 0,
    this.clientId,
    this.clientName,
    this.paidByUserId,
    this.paidByName,
    required this.source,
    required this.receipts,
    this.createdByName,
    this.paymentSource,
    this.notes,
    this.labels = const [],
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;
  final String companyId;
  final String description;
  final int amountPence;

  /// The currency paid in, when not sterling; [amountPence] is the converted
  /// sterling figure the books use.
  final String? currency;

  /// The amount in [currency], in minor units (cents).
  final int? originalAmountMinor;

  /// As the web shows it, e.g. "£9.60 (US\$12.00)".
  final String? amountFormatted;
  final String category;
  final DateTime expenseDate;
  final String status;
  final bool billable;
  final int vatRate;

  /// e.g. `reduced`; null from servers older than tax codes.
  final String? taxCode;

  /// e.g. "Reduced rate", as the web shows it.
  final String? taxCodeLabel;

  /// The VAT on the expense, in pence.
  final int vatPence;
  final String? clientId;
  final String? clientName;
  final String? paidByUserId;
  final String? paidByName;
  final String source;
  final List<ExpenseReceipt> receipts;
  final String? createdByName;

  /// How a pending emailed expense was probably paid; null once reviewed.
  final ExpensePaymentSource? paymentSource;

  /// The team's own note and labels; not part of the accountant pack.
  final String? notes;
  final List<ExpenseLabel> labels;
  final DateTime createdAt;
  final DateTime updatedAt;

  bool get isPending => status == 'pending';
  bool get isRecorded => status == 'recorded';
  bool get isReimbursable => status == 'reimbursable';
  bool get isReimbursed => status == 'reimbursed';
  bool get isCompanyPaid => status == 'company_paid';

  String get statusLabel => expenseStatusLabel(status);

  bool get isForeign => currency != null && originalAmountMinor != null;

  /// Sterling, then the amount paid when in another currency, as on the web.
  String get displayAmount =>
      amountFormatted ?? CurrencyUtils.formatPence(amountPence);

  factory Expense.fromJson(Map<String, dynamic> json) {
    return Expense(
      id: asString(json['id']),
      companyId: asString(json['companyId']),
      description: asString(json['description']),
      amountPence: asInt(json['amountPence']),
      currency: json['currency'] is String ? json['currency'] as String : null,
      originalAmountMinor: json['originalAmountMinor'] == null
          ? null
          : asInt(json['originalAmountMinor']),
      amountFormatted: json['amountFormatted'] is String
          ? json['amountFormatted'] as String
          : null,
      category: asString(json['category'], 'Other'),
      expenseDate: asDateTime(json['expenseDate'] ?? json['spentAt']),
      status: asString(json['status'], 'recorded'),
      billable: json['billable'] == true,
      vatRate: asInt(json['vatRate']),
      taxCode: json['taxCode'] is String ? json['taxCode'] as String : null,
      taxCodeLabel: json['taxCodeLabel'] is String
          ? json['taxCodeLabel'] as String
          : null,
      vatPence: asInt(json['vatPence']),
      clientId: json['clientId'] as String?,
      clientName: json['clientName'] as String?,
      paidByUserId: json['paidByUserId'] as String?,
      paidByName: json['paidByName'] as String?,
      source: asString(json['source'], 'manual'),
      receipts: asList(json['receipts'])
          .whereType<Map>()
          .map((e) => ExpenseReceipt.fromJson(asMap(e)))
          .toList(),
      createdByName: json['createdByName'] as String?,
      paymentSource: json['paymentSource'] is Map
          ? ExpensePaymentSource.fromJson(asMap(json['paymentSource']))
          : null,
      notes: json['notes'] is String && (json['notes'] as String).isNotEmpty
          ? json['notes'] as String
          : null,
      labels: asList(json['labels'])
          .whereType<Map>()
          .map((e) => ExpenseLabel.fromJson(asMap(e)))
          .toList(),
      createdAt: asDateTime(json['createdAt']),
      updatedAt: asDateTime(json['updatedAt'] ?? json['createdAt']),
    );
  }
}

/// A company label, as on the web (name and one of the web's colours).
class ExpenseLabel {
  ExpenseLabel({required this.id, required this.name, required this.color});

  final String id;
  final String name;
  final String color;

  factory ExpenseLabel.fromJson(Map<String, dynamic> json) => ExpenseLabel(
        id: asString(json['id']),
        name: asString(json['name']),
        color: asString(json['color'], 'slate'),
      );
}

/// One page of the expense list.
class ExpensePage {
  ExpensePage({required this.items, required this.hasMore});

  final List<Expense> items;
  final bool hasMore;
}

/// The server's suggestion for how an emailed expense was paid, and why.
class ExpensePaymentSource {
  ExpensePaymentSource({
    this.suggestedStatus,
    required this.conflict,
    required this.notes,
  });

  /// `reimbursable` or `company_paid`; null when unknown or the clues disagree.
  final String? suggestedStatus;
  final bool conflict;
  final List<String> notes;

  factory ExpensePaymentSource.fromJson(Map<String, dynamic> json) {
    final status = json['suggestedStatus'];
    return ExpensePaymentSource(
      suggestedStatus: status is String ? status : null,
      conflict: json['conflict'] == true,
      notes: asList(json['notes']).map(asString).toList(),
    );
  }
}

class ExpenseReceipt {
  ExpenseReceipt({
    required this.id,
    required this.filename,
    this.url,
    this.fileSizeBytes,
    required this.uploadedAt,
  });

  final String id;
  final String filename;
  final String? url;
  final int? fileSizeBytes;
  final DateTime uploadedAt;

  factory ExpenseReceipt.fromJson(Map<String, dynamic> json) {
    return ExpenseReceipt(
      id: asString(json['id']),
      filename: asString(json['filename'], 'receipt'),
      url: json['url'] as String?,
      fileSizeBytes: json['fileSizeBytes'] == null
          ? null
          : asInt(json['fileSizeBytes']),
      uploadedAt: asDateTime(json['uploadedAt']),
    );
  }
}

/// Receipt files the server accepts, as on the web upload.
const receiptFileExtensions = ['pdf', 'jpg', 'jpeg', 'png', 'heic', 'webp'];

bool isPdfPath(String path) => path.toLowerCase().endsWith('.pdf');

/// A downloaded receipt file.
class ReceiptFile {
  ReceiptFile({
    required this.filename,
    required this.contentType,
    required this.bytes,
  });

  final String filename;
  final String contentType;
  final Uint8List bytes;

  bool get isImage => contentType.startsWith('image/');
  bool get isPdf =>
      contentType == 'application/pdf' ||
      filename.toLowerCase().endsWith('.pdf');
}

class CreateExpenseRequest {
  CreateExpenseRequest({
    required this.description,
    this.amountPence,
    this.currency,
    this.originalAmount,
    required this.category,
    required this.expenseDate,
    required this.status,
    this.paidByUserId,
    this.billable = false,
    this.clientId,
    this.orderId,
    this.vatRate = 0,
    this.taxCode,
    this.vatPounds,
    this.vatSource,
    this.mileageMiles,
    this.mileageRatePence,
    this.clientRequestId,
  });

  /// One id per captured expense, so a retry after going offline isn't
  /// saved twice.
  final String? clientRequestId;

  final String description;

  /// Sterling. Leave null for a foreign expense to have the server convert
  /// [originalAmount] at the Bank of England rate.
  final int? amountPence;

  /// Set with [originalAmount] when paid in another currency.
  final String? currency;

  /// The amount paid in [currency], as typed, e.g. "12.50".
  final String? originalAmount;
  final String category;
  final DateTime expenseDate;

  /// One of [expensePaymentStatuses].
  final String status;
  final String? paidByUserId;
  final bool billable;
  final String? clientId;
  final String? orderId;

  /// Still sent alongside [taxCode] for servers that only know rates.
  final int vatRate;

  /// One of the codes from [ExpenseOptions.taxCodes]; null when the company
  /// isn't VAT registered or for mileage.
  final String? taxCode;

  /// The VAT in pounds, e.g. "2.00", when it was read from the receipt or
  /// typed. Null lets the server work it out from the rate.
  final String? vatPounds;

  /// `receipt` or `manual`, set with [vatPounds].
  final String? vatSource;

  /// Set both to log a mileage allowance; the server works out the amount.
  final num? mileageMiles;
  final int? mileageRatePence;

  bool get isMileage => mileageMiles != null;

  bool get isForeign =>
      currency != null && currency!.toUpperCase() != 'GBP' && !isMileage;

  Map<String, dynamic> toJson() => {
        'description': description,
        if (amountPence != null) 'amountPence': amountPence,
        if (isForeign) ...{
          'currency': currency!.toUpperCase(),
          'originalAmount': originalAmount,
        },
        'category': category,
        'expenseDate': expenseDate.toIso8601String().split('T').first,
        'status': status,
        'paidByUserId': paidByUserId,
        'billable': billable,
        'clientId': clientId,
        'orderId': orderId,
        'vatRate': vatRate,
        'taxCode': ?taxCode,
        if (vatSource != null && vatPounds != null) ...{
          'vatPounds': vatPounds,
          'vatSource': vatSource,
        },
        'clientRequestId': ?clientRequestId,
        if (isMileage) ...{
          'useMileage': true,
          'mileageMiles': mileageMiles,
          'mileageRatePence': mileageRatePence,
        },
      };
}

/// What the server read from a receipt photo.
class ReceiptExtraction {
  ReceiptExtraction({
    this.description,
    this.amountPounds,
    this.spentAt,
    this.category,
    this.currency,
    this.vatPounds,
    required this.confidence,
  });

  final String? description;
  final String? amountPounds;
  final DateTime? spentAt;
  final String? category;

  /// e.g. GBP, USD; null when not detected.
  final String? currency;

  /// The VAT shown on the receipt, e.g. "2.00", in the receipt's currency.
  final String? vatPounds;

  /// `high`, `partial` or `none`.
  final String confidence;

  bool get isForeignCurrency =>
      currency != null && currency!.toUpperCase() != 'GBP';

  /// Same wording as the web receipt field.
  String get summary {
    final parts = [
      if (description != null) 'description',
      if (amountPounds != null) 'amount',
      if (spentAt != null) 'date',
      if (category != null) 'category',
      if (vatPounds != null) 'VAT',
    ];
    if (parts.isEmpty) return 'No fields could be read — fill in the details manually.';
    return 'Filled: ${parts.join(', ')}';
  }

  factory ReceiptExtraction.fromJson(Map<String, dynamic> json) {
    String? text(String key) {
      final value = json[key];
      return value is String && value.trim().isNotEmpty ? value.trim() : null;
    }

    final date = text('spentAt');
    return ReceiptExtraction(
      description: text('description'),
      amountPounds: text('amountPounds'),
      spentAt: date == null ? null : DateTime.tryParse(date),
      category: text('category'),
      currency: text('currency'),
      vatPounds: text('vatPounds'),
      confidence: text('confidence') ?? 'none',
    );
  }
}

/// Choices for the capture and approve forms, loaded from the server.
class ExpenseOptions {
  ExpenseOptions({
    required this.categories,
    this.currencies = const ['GBP'],
    required this.payers,
    this.defaultPayerId,
    required this.clients,
    required this.orders,
    required this.vatRegistered,
    required this.defaultVatRate,
    this.taxCodes = fallbackExpenseTaxCodes,
    this.defaultTaxCode,
    this.defaultMileageRatePence = 45,
  });

  final List<String> categories;

  /// GBP first, then the currencies the server can convert.
  final List<String> currencies;
  final List<ExpenseChoice> payers;
  final String? defaultPayerId;
  final List<ExpenseChoice> clients;
  final List<ExpenseOrderChoice> orders;
  final bool vatRegistered;
  final int defaultVatRate;

  /// The tax codes an expense can use, in the web picker's order.
  final List<ExpenseTaxCode> taxCodes;

  /// The company's default code, e.g. `standard`.
  final String? defaultTaxCode;
  final int defaultMileageRatePence;

  /// The default code if it's in [taxCodes], else the one matching
  /// [defaultVatRate] (for servers older than tax codes), else the first.
  String get initialTaxCode {
    if (taxCodes.any((t) => t.code == defaultTaxCode)) return defaultTaxCode!;
    return taxCodeForRate(defaultVatRate) ?? taxCodes.first.code;
  }

  /// The code a bare rate stands for: 20% standard, 5% reduced, 0% zero rated.
  String? taxCodeForRate(int rate) {
    final code = switch (rate) {
      20 => 'standard',
      5 => 'reduced',
      0 => 'zero_rated',
      _ => null,
    };
    return taxCodes.any((t) => t.code == code) ? code : null;
  }

  ExpenseTaxCode? taxCode(String? code) {
    for (final t in taxCodes) {
      if (t.code == code) return t;
    }
    return null;
  }

  factory ExpenseOptions.fromJson(Map<String, dynamic> json) {
    List<ExpenseChoice> choices(dynamic value) => asList(value)
        .whereType<Map>()
        .map((e) => ExpenseChoice.fromJson(asMap(e)))
        .toList();
    final categories = asList(json['categories']).map(asString).toList();
    final currencies = asList(json['currencies']).map(asString).toList();
    final taxCodes = asList(json['taxCodes'])
        .whereType<Map>()
        .map((e) => ExpenseTaxCode.fromJson(asMap(e)))
        .where((t) => t.code.isNotEmpty)
        .toList();
    return ExpenseOptions(
      categories: categories.isEmpty ? expenseCategories : categories,
      currencies: currencies.isEmpty ? const ['GBP'] : currencies,
      payers: choices(json['payers']),
      defaultPayerId: json['defaultPayerId'] as String?,
      clients: choices(json['clients']),
      orders: asList(json['orders'])
          .whereType<Map>()
          .map((e) => ExpenseOrderChoice.fromJson(asMap(e)))
          .toList(),
      vatRegistered: json['vatRegistered'] == true,
      defaultVatRate: asInt(json['defaultVatRate']),
      taxCodes: taxCodes.isEmpty ? fallbackExpenseTaxCodes : taxCodes,
      defaultTaxCode: json['defaultTaxCode'] is String
          ? json['defaultTaxCode'] as String
          : null,
      defaultMileageRatePence: asInt(json['defaultMileageRatePence'], 45),
    );
  }
}

/// A VAT tax code an expense can use (src/lib/tax-codes.ts).
class ExpenseTaxCode {
  const ExpenseTaxCode({
    required this.code,
    required this.label,
    required this.rate,
  });

  final String code;
  final String label;

  /// The VAT rate the code applies, e.g. 20; 0 for every unrated code.
  final int rate;

  bool get rated => rate > 0;

  /// e.g. "Standard rate (20%)" or "Exempt".
  String get display => rated ? '$label ($rate%)' : label;

  factory ExpenseTaxCode.fromJson(Map<String, dynamic> json) => ExpenseTaxCode(
        code: asString(json['code']),
        label: asString(json['label'], asString(json['code'])),
        rate: asInt(json['rate']),
      );
}

/// The expense codes, for a server that doesn't send them yet. Same labels
/// and order as taxCodesFor("purchases") on the web.
const fallbackExpenseTaxCodes = [
  ExpenseTaxCode(code: 'standard', label: 'Standard rate', rate: 20),
  ExpenseTaxCode(code: 'reduced', label: 'Reduced rate', rate: 5),
  ExpenseTaxCode(code: 'zero_rated', label: 'Zero rated', rate: 0),
  ExpenseTaxCode(code: 'exempt', label: 'Exempt', rate: 0),
  ExpenseTaxCode(code: 'outside_scope', label: 'Outside the scope of VAT', rate: 0),
  ExpenseTaxCode(code: 'reverse_charge', label: 'Reverse charge', rate: 0),
  ExpenseTaxCode(code: 'postponed_import', label: 'Postponed import VAT', rate: 0),
];

class ExpenseChoice {
  ExpenseChoice({required this.id, required this.name});

  final String id;
  final String name;

  factory ExpenseChoice.fromJson(Map<String, dynamic> json) =>
      ExpenseChoice(id: asString(json['id']), name: asString(json['name']));
}

class ExpenseOrderChoice {
  ExpenseOrderChoice({
    required this.id,
    required this.number,
    required this.clientId,
    required this.clientName,
  });

  final String id;
  final String number;
  final String clientId;
  final String clientName;

  factory ExpenseOrderChoice.fromJson(Map<String, dynamic> json) =>
      ExpenseOrderChoice(
        id: asString(json['id']),
        number: asString(json['number']),
        clientId: asString(json['clientId']),
        clientName: asString(json['clientName']),
      );
}

/// Fallback when the options endpoint is unavailable; matches the web list.
const expenseCategories = [
  'Travel',
  'Meals',
  'Software',
  'Office',
  'Marketing',
  'Professional fees',
  'Equipment',
  'Training',
  'Other',
];

/// How an expense was paid, as chosen on the web form and review.
const expensePaymentStatuses = ['recorded', 'reimbursable', 'company_paid'];

/// Every status an expense can have, for the list filter.
const expenseStatuses = [
  'pending',
  'recorded',
  'reimbursable',
  'reimbursed',
  'company_paid',
  'in_opening_balance',
  'disallowed',
];

/// Same labels as the web (`expenseStatusLabel`).
String expenseStatusLabel(String status) {
  switch (status) {
    case 'pending':
      return 'Pending review';
    case 'recorded':
      return 'Recorded';
    case 'reimbursable':
      return 'Reimbursable';
    case 'reimbursed':
      return 'Reimbursed';
    case 'company_paid':
      return 'Company paid';
    case 'in_opening_balance':
      return 'Included in opening balances';
    case 'disallowed':
      return 'Not allowed';
    default:
      return status;
  }
}
