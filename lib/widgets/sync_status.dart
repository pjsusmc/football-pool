import 'dart:async';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../models/pool.dart';
import '../services/pool_service.dart';

/// "Scores updated 12 minutes ago". The sync job stamps the pool each time it runs, so this shows
/// how fresh the scores are and turns orange if the job seems to have fallen behind.
class SyncStatus extends StatefulWidget {
  final String poolId;
  const SyncStatus({super.key, required this.poolId});

  @override
  State<SyncStatus> createState() => _SyncStatusState();
}

class _SyncStatusState extends State<SyncStatus> {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    // Re-draw every 30 seconds so "5 minutes ago" keeps counting up.
    _timer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  static String _ago(Duration d) {
    if (d.inMinutes < 1) return 'just now';
    if (d.inMinutes < 60) return '${d.inMinutes} minute${d.inMinutes == 1 ? '' : 's'} ago';
    if (d.inHours < 24) return '${d.inHours} hour${d.inHours == 1 ? '' : 's'} ago';
    return '${d.inDays} day${d.inDays == 1 ? '' : 's'} ago';
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<Pool>(
      stream: context.read<PoolService>().watchPool(widget.poolId),
      builder: (context, snap) {
        final at = snap.data?.lastSyncAt;
        if (at == null) return const SizedBox.shrink(); // not stamped yet (before the first sync)
        final age = DateTime.now().difference(at);
        final delayed = age > const Duration(minutes: 45);
        final color = delayed ? Colors.orange.shade800 : Theme.of(context).hintColor;
        return Padding(
          padding: const EdgeInsets.fromLTRB(16, 6, 16, 2),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(delayed ? Icons.sync_problem : Icons.sync, size: 14, color: color),
              const SizedBox(width: 6),
              Flexible(
                child: Text(
                  delayed
                      ? 'Scores updated ${_ago(age)} (sync may be delayed)'
                      : 'Scores updated ${_ago(age)}',
                  style: TextStyle(fontSize: 12, color: color),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}
