import subprocess
import threading
import unittest
from unittest.mock import Mock, patch

from utils.asset_warmup import AssetWarmup


class AssetWarmupTests(unittest.TestCase):
    def setUp(self):
        self.manager = Mock(spec_set=['get_python_and_env'])
        self.manager.get_python_and_env.return_value = ('next-python', {'PATH': 'next-bin'})
        self.warmup = AssetWarmup(self.manager)
        self.launch = self.enterContext(patch('utils.asset_warmup.subprocess.Popen'))
        self.process = self.launch.return_value
        self.process.wait.return_value = 0
        self.process.poll.return_value = 0
        self.warning = self.enterContext(patch('utils.asset_warmup.logger.warning'))
        self.addCleanup(self.warmup.close)

    def run_warmup(self):
        self.warmup.start()
        self.assertTrue(self.warmup._done.wait(5), 'startup did not release waiting jobs')

    def test_only_one_download_for_repeated_starts(self):
        self.run_warmup()
        self.warmup.start()
        self.assertEqual(self.warmup.state, 'ready')
        self.manager.get_python_and_env.assert_called_once_with('pdf2zh_next')
        self.launch.assert_called_once()
        cmd = self.launch.call_args.args[0]
        self.assertEqual(cmd[0], 'next-python')
        self.assertIn('-I', cmd)
        self.assertIn('babeldoc.assets.assets import warmup', cmd[-1])
        self.assertEqual(self.launch.call_args.kwargs['env'], {'PATH': 'next-bin'})
        self.warning.assert_not_called()

    def test_install_failure_releases_waiting_jobs_and_redacts_details(self):
        self.manager.get_python_and_env.side_effect = RuntimeError('api_key=private-test-value')
        self.run_warmup()
        self.assertEqual(self.warmup.state, 'retry-on-demand')
        self.launch.assert_not_called()
        self.warning.assert_called_once()
        self.assertNotIn('private-test-value', str(self.warning.call_args))
        self.warmup.wait_for_startup(None)

    def test_nonzero_exit_does_not_report_ready(self):
        self.process.wait.return_value = 1
        self.run_warmup()
        self.assertEqual(self.warmup.state, 'retry-on-demand')
        self.warning.assert_called_once()

    def test_timeout_kills_and_reaps_the_asset_process(self):
        self.process.wait.side_effect = [subprocess.TimeoutExpired('warmup', 1200), -1]
        self.run_warmup()
        self.process.kill.assert_called_once_with()
        self.assertEqual(self.process.wait.call_count, 2)
        self.assertEqual(self.warmup.state, 'retry-on-demand')

    def test_one_job_can_cancel_without_aborting_shared_setup(self):
        with patch('utils.asset_warmup.task_manager.report_stage') as stage, patch(
            'utils.execute.task_manager.get_task', return_value={'state': 'cancelling'}
        ), patch.object(self.warmup._done, 'wait', side_effect=[False, True]):
            with self.assertRaisesRegex(RuntimeError, '已取消'):
                self.warmup.wait_for_startup('job-1')
        self.assertEqual(stage.call_args.kwargs['task_id'], 'job-1')
        self.assertEqual(self.warmup.state, 'preparing')
        self.run_warmup()
        self.warmup.wait_for_startup(None)
        self.assertEqual(self.warmup.state, 'ready')

    def test_close_before_start_does_not_install_or_block(self):
        self.warmup.close()
        self.warmup.start()
        self.assertTrue(self.warmup._done.wait(1))
        self.manager.get_python_and_env.assert_not_called()
        self.launch.assert_not_called()

    def test_shutdown_during_setup_stops_the_child_without_a_download_warning(self):
        running, stopped = threading.Event(), threading.Event()

        def wait(timeout):
            running.set()
            stopped.wait(5)
            return 1

        self.process.wait.side_effect = wait
        self.process.poll.return_value = None
        self.process.terminate.side_effect = stopped.set
        self.warmup.start()
        self.assertTrue(running.wait(5))
        self.warmup.close()
        self.warmup.close()
        self.assertTrue(self.warmup._done.wait(5))
        self.process.terminate.assert_called_once_with()
        self.warning.assert_not_called()
