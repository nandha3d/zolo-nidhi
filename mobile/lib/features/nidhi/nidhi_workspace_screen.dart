import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:zolofund/core/auth/auth_controller.dart';
import 'package:zolofund/core/l10n/language_controller.dart';
import 'package:zolofund/core/network/dio_client.dart';
import 'package:zolofund/data/repositories/customer_repository.dart';
import 'package:zolofund/data/services/loan_service.dart';
import 'package:zolofund/shared/widgets/branch_switcher.dart';

typedef _Record = ({
  String code,
  String name,
  String subtitle,
  String? status,
  String? kind,
  String? scheduleId
});

String _displayAmount(Map<String, dynamic> row, String field, String raw) =>
    row[field] as String? ?? "₹${row[raw]}";

enum _Directory { customers, loans, members, deposits }

typedef _Search = ({_Directory directory, String query, String sharesLabel});

final _recordsProvider = FutureProvider.autoDispose
    .family<List<_Record>, _Search>((ref, search) async {
  final user = ref.watch(authControllerProvider).user;
  if (user == null || !user.isNidhiSandbox) return [];
  final deposits = search.directory == _Directory.deposits;
  if (search.directory == _Directory.members || deposits) {
    if (!user.hasModule(deposits ? 'nidhi-deposits' : 'nidhi-members')) {
      return [];
    }
    final dio = ref.watch(dioProvider);
    final result = <_Record>[];
    String? cursor;
    for (var page = 0; page < 50; page++) {
      final response = await dio.get<Map<String, dynamic>>(
        deposits ? '/nidhi/deposits' : '/nidhi/members',
        queryParameters: {
          'q': search.query,
          'limit': 100,
          if (cursor != null) 'cursor': cursor,
        },
      );
      final envelope = response.data!;
      final rows =
          (envelope['data'] as List<dynamic>).cast<Map<String, dynamic>>();
      for (final row in rows) {
        if (deposits) {
          result.add(
            (
              code: row['accountNumber'] as String,
              name: row['name'] as String,
              subtitle: "${_displayAmount(row, 'principalDisplay', 'postedPrincipal')} · "
                  "${row['maturityDisplay'] ?? row['maturityDate']}",
              status: switch (row['status']) {
                'active' => 'status.active',
                'funding_pending' => 'nidhi.fundingPending',
                _ => 'status.pending',
              },
              kind: row['kind'] == 'FD'
                  ? 'nidhi.fixedDeposit'
                  : 'nidhi.recurringDeposit',
              scheduleId: row['kind'] == 'RD' ? row['id'] as String : null,
            ),
          );
        } else {
          result.add(
            (
              code: row['memberNumber'] as String,
              name: row['name'] as String,
              subtitle:
                  "${row['customerCode']} · ${search.sharesLabel} ${row['shareCount']}",
              status: row['kycStatus'] == 'verified'
                  ? 'nidhi.kycVerified'
                  : 'nidhi.kycPending',
              kind: null,
              scheduleId: null,
            ),
          );
        }
      }
      cursor = (envelope['pagination'] as Map<String, dynamic>?)?['nextCursor']
          as String?;
      if (cursor == null) break;
    }
    return result;
  }
  if (search.directory == _Directory.loans) {
    if (!user.hasModule('loans')) return [];
    final loans = await ref.watch(loanServiceProvider).list(q: search.query);
    return [
      for (final loan in loans)
        (
          code: loan['loanCode'] as String,
          name: (loan['customer'] as Map<String, dynamic>)['name'] as String,
          subtitle: loan['principalDisplay'] as String,
          status: null,
          kind: null,
          scheduleId: null,
        ),
    ];
  }
  if (!user.hasModule('customers')) return [];
  final customers =
      await ref.watch(customerRepositoryProvider).list(query: search.query);
  return [
    for (final customer in customers)
      (
        code: customer.customerCode,
        name: customer.name,
        subtitle: customer.phone,
        status: null,
        kind: null,
        scheduleId: null,
      ),
  ];
});

class NidhiWorkspaceScreen extends ConsumerStatefulWidget {
  const NidhiWorkspaceScreen({super.key});

  @override
  ConsumerState<NidhiWorkspaceScreen> createState() => _NidhiWorkspaceState();
}

class _NidhiWorkspaceState extends ConsumerState<NidhiWorkspaceScreen> {
  _Directory _directory = _Directory.customers;
  String _query = '';
  final _search = TextEditingController();

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  void _submitSearch(String text) => setState(() => _query = text.trim());

  void _showRecurringSchedule(String id, T t) {
    final dio = ref.read(dioProvider);
    var page = 1;
    Future<Map<String, dynamic>> load() async {
      final result = await dio.get<Map<String, dynamic>>(
        '/nidhi/deposits/$id/schedule',
        queryParameters: {'page': page},
      );
      return result.data!;
    }

    var request = load();
    showDialog<void>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: Text(t.x('loan.payment_schedule')),
          content: SizedBox(
            width: 420,
            height: 280,
            child: FutureBuilder<Map<String, dynamic>>(
              future: request,
              builder: (context, snapshot) {
                if (snapshot.connectionState != ConnectionState.done) {
                  return const Center(child: CircularProgressIndicator());
                }
                if (snapshot.hasError || !snapshot.hasData) {
                  return Center(
                    child: TextButton(
                      onPressed: () => setDialogState(() => request = load()),
                      child: Text(t.x('common.retry')),
                    ),
                  );
                }
                final rows = (snapshot.data!['data'] as List<dynamic>)
                    .cast<Map<String, dynamic>>();
                final pagination =
                    snapshot.data!['pagination'] as Map<String, dynamic>;
                if (rows.isEmpty) return Text(t.x('nidhi.no_records'));
                final more = page * (pagination['pageSize'] as int) <
                    (pagination['total'] as int);
                return ListView.builder(
                  itemCount: rows.length + (more ? 1 : 0),
                  itemBuilder: (context, index) {
                    if (index == rows.length) {
                      return TextButton(
                        onPressed: () => setDialogState(() {
                          page++;
                          request = load();
                        }),
                        child: Text(t.x('btn.next')),
                      );
                    }
                    final row = rows[index];
                    return ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text((row['dueDisplay'] ?? row['dueDate']) as String),
                      subtitle: Text(
                        "${_displayAmount(row, 'amountDisplay', 'amount')} · "
                        "${t.x('loan.lbl_outstanding')} "
                        "${_displayAmount(row, 'remainingDisplay', 'remaining')}",
                      ),
                    );
                  },
                );
              },
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: Text(t.x('common.close')),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final t = T.of(ref);
    final user = ref.watch(authControllerProvider).user;
    if (user == null || !user.isNidhiSandbox) return const SizedBox.shrink();
    final hasCustomers = user.hasModule('customers');
    final hasLoans = user.hasModule('loans');
    final hasMembers = user.hasModule('nidhi-members');
    final directories = {
      if (hasCustomers) _Directory.customers: 'nav.customers',
      if (hasLoans) _Directory.loans: 'nav.loans',
      if (hasMembers) _Directory.members: 'nidhi.members',
      if (user.hasModule('nidhi-deposits'))
        _Directory.deposits: 'nidhi.deposits',
    };
    final directory = directories.containsKey(_directory) || directories.isEmpty
        ? _directory
        : directories.keys.first;
    final search =
        (directory: directory, query: _query, sharesLabel: t.x('nidhi.shares'));
    final records = ref.watch(_recordsProvider(search));
    final colors = Theme.of(context).colorScheme;

    return Scaffold(
      appBar: AppBar(
        title: Text(user.productName ?? 'NidhiCore Finance'),
        actions: [
          IconButton(
            tooltip: t.x('nidhi.sign_out'),
            onPressed: () => ref.read(authControllerProvider.notifier).logout(),
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            Container(
              width: double.infinity,
              color: colors.surfaceContainer,
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(t.x('nidhi.read_only_sandbox')),
                  const BranchSwitcherLabel(),
                  if (directories.length > 1)
                    Wrap(
                      spacing: 8,
                      children: [
                        for (final entry in directories.entries)
                          ChoiceChip(
                            label: Text(t.x(entry.value)),
                            selected: directory == entry.key,
                            onSelected: (_) =>
                                setState(() => _directory = entry.key),
                          ),
                      ],
                    ),
                  TextField(
                    controller: _search,
                    textInputAction: TextInputAction.search,
                    onSubmitted: _submitSearch,
                    decoration: InputDecoration(
                      labelText: t.x('common.search'),
                      suffixIcon: IconButton(
                        tooltip: t.x('common.search'),
                        onPressed: () => _submitSearch(_search.text),
                        icon: const Icon(Icons.search),
                      ),
                    ),
                  ),
                ],
              ),
            ),
            Expanded(
              child: records.when(
                skipLoadingOnRefresh: false,
                skipLoadingOnReload: false,
                loading: () => const Center(child: CircularProgressIndicator()),
                error: (_, __) => Center(
                  child: TextButton(
                    onPressed: () => ref.invalidate(_recordsProvider(search)),
                    child: Text(t.x('common.retry')),
                  ),
                ),
                data: (items) => items.isEmpty
                    ? Center(child: Text(t.x('nidhi.no_records')))
                    : ListView.separated(
                        itemCount: items.length,
                        separatorBuilder: (_, __) => const Divider(height: 1),
                        itemBuilder: (context, index) {
                          final item = items[index];
                          return ListTile(
                            title: Text(item.name),
                            subtitle: Text(
                              [
                                if (item.kind != null) t.x(item.kind!),
                                item.code,
                                item.subtitle,
                                if (item.status != null) t.x(item.status!),
                              ].join('\n'),
                            ),
                            isThreeLine: true,
                            onTap: item.scheduleId == null
                                ? null
                                : () =>
                                    _showRecurringSchedule(item.scheduleId!, t),
                          );
                        },
                      ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
