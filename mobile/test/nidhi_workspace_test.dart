import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive/hive.dart';
import 'package:zolofund/core/auth/auth_controller.dart';
import 'package:zolofund/core/auth/auth_storage.dart';
import 'package:zolofund/core/network/dio_client.dart';
import 'package:zolofund/core/router/app_router.dart';
import 'package:zolofund/data/models/user.dart';
import 'package:zolofund/data/repositories/auth_repository.dart';
import 'package:zolofund/data/services/auth_service.dart';
import 'package:zolofund/data/services/fcm_service.dart';

const _sandboxUser = User(
  id: 'synthetic-staff',
  name: 'Synthetic staff',
  phone: '0000000000',
  username: 'synthetic-staff',
  role: UserRole.admin,
  appType: AppType.microlending,
  status: 'active',
  totpEnabled: false,
  enabledModules: ['customers', 'loans', 'nidhi-deposits'],
  branchId: 'synthetic-branch',
  tenantSlug: 'synthetic',
  edition: 'NIDHI_CORE',
  productName: 'NidhiCore Finance',
);

class _StaffRepository extends AuthRepository {
  _StaffRepository(Dio dio) : super(AuthService(dio), AuthStorage.standalone());

  @override
  Future<User?> currentUser() async => _sandboxUser;
}

class _DirectoryAdapter implements HttpClientAdapter {
  final requests = <String>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options.path);
    final List<Map<String, Object>> data = switch (options.path) {
      '/customers' => [
          {
            'id': 'customer-1',
            'customerCode': 'SYN-001',
            'name': 'Synthetic customer',
            'phone': '0000000001',
            'status': 'active',
          },
        ],
      '/loans' => [
          {
            'loanCode': 'SYN-LOAN-001',
            'customer': {'name': 'Synthetic customer'},
            'principal': '1000.00',
            'principalDisplay': '₹1,000',
          },
        ],
      '/nidhi/deposits' => [
          {
            'id': 'rd1',
            'accountNumber': 'SYN-RD-001',
            'name': 'Synthetic recurring member',
            'kind': 'RD',
            'status': 'active',
            'postedPrincipal': '160.00',
            'maturityDisplay': '04/12/2027',
            'maturityDate': '2027-12-04',
          },
        ],
      '/nidhi/deposits/rd1/schedule' => [
          {
            'sequence': 1,
            'dueDate': '2026-12-04',
            'amount': '100.00',
            'remaining': '40.00',
            'remainingDisplay': 'INR 40.00',
            'dueDisplay': '04/12/2026',
          },
        ],
      _ => [],
    };
    final pagination = options.path.endsWith('/schedule')
        ? {'page': 1, 'pageSize': 20, 'total': 1}
        : null;
    return ResponseBody.fromString(
      jsonEncode({'data': data, 'error': null, 'pagination': pagination}),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const evidenceFile = String.fromEnvironment('NIDHI_FLUTTER_SCREENSHOT');
  const evidenceFont = String.fromEnvironment('NIDHI_FLUTTER_SCREENSHOT_FONT');
  setUpAll(() async {
    Hive.init(Directory.systemTemp.createTempSync('nidhi-widget-').path);
    if (evidenceFont.isNotEmpty) {
      final loader = FontLoader('NidhiEvidence');
      loader
          .addFont(File(evidenceFont).readAsBytes().then(ByteData.sublistView));
      await loader.load();
    }
  });
  tearDownAll(Hive.close);

  test('sandbox edition survives session serialization', () {
    expect(User.fromJson(_sandboxUser.toJson()).isNidhiSandbox, isTrue);
    expect(
      _sandboxUser.copyWith(branchId: 'another').productName,
      'NidhiCore Finance',
    );
    final legacy = _sandboxUser.toJson()..remove('edition');
    expect(User.fromJson(legacy).isNidhiSandbox, isFalse);
  });

  testWidgets('sandbox deep links remain inside the read workspace at 320 px',
      (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 720);
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final adapter = _DirectoryAdapter();
    final dio = Dio(BaseOptions(baseUrl: 'http://localhost/api/v1'))
      ..httpClientAdapter = adapter;
    final boundary = GlobalKey();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          dioProvider.overrideWithValue(dio),
          authControllerProvider.overrideWith(
            (ref) => AuthController(
              _StaffRepository(dio),
              FcmService(dio),
              const Stream<void>.empty(),
            ),
          ),
        ],
        child: Consumer(
          builder: (context, ref, _) {
            return RepaintBoundary(
              key: boundary,
              child: MaterialApp.router(
                routerConfig: ref.watch(appRouterProvider),
                debugShowCheckedModeBanner: false,
                theme: ThemeData(
                  fontFamily: evidenceFont.isEmpty ? null : 'NidhiEvidence',
                ),
              ),
            );
          },
        ),
      ),
    );
    await tester.pumpAndSettle(const Duration(seconds: 2));
    expect(find.text('NidhiCore Finance'), findsOneWidget);
    expect(find.text('Synthetic customer'), findsOneWidget);
    final context = tester.element(find.text('NidhiCore Finance'));
    final container = ProviderScope.containerOf(context);
    container.read(appRouterProvider).go('/chits');
    await tester.pumpAndSettle();
    expect(find.text('NidhiCore Finance'), findsOneWidget);
    expect(adapter.requests, isNot(contains('/chits')));
    await tester.tap(find.text('Loans'));
    await tester.pumpAndSettle();
    expect(find.textContaining('SYN-LOAN-001'), findsOneWidget);
    expect(find.textContaining('₹1,000'), findsOneWidget);
    expect(tester.takeException(), isNull);
    if (evidenceFile.isNotEmpty) {
      await tester.runAsync(() async {
        final render = boundary.currentContext!.findRenderObject()!
            as RenderRepaintBoundary;
        final image = await render.toImage();
        final bytes = (await image.toByteData(format: ui.ImageByteFormat.png))!;
        await File(evidenceFile).writeAsBytes(bytes.buffer.asUint8List());
        image.dispose();
      });
    }
    await tester.tap(find.text('Deposits'));
    await tester.pumpAndSettle();
    expect(find.textContaining('₹160.00 · 04/12/2027'), findsOneWidget);
    await tester.tap(find.text('Synthetic recurring member'));
    await tester.pumpAndSettle();
    expect(find.text('Payment Schedule'), findsOneWidget);
    expect(find.textContaining('INR 40.00'), findsOneWidget);
    expect(find.text('04/12/2026'), findsOneWidget);
    expect(adapter.requests, contains('/nidhi/deposits/rd1/schedule'));
    expect(tester.takeException(), isNull);
  });
}
