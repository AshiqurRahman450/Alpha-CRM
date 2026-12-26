import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User, IUser } from '../models';
import { config } from '../config';
import { authenticate, AuthRequest } from '../middleware/auth';
import { ALL_BDMS } from '../scripts/seed_bdm';

export const authRouter = Router();

const isNitheshBabuUser = (user?: { email?: string; name?: string } | null): boolean => {
  if (!user) return false;
  const email = String(user.email || '').toLowerCase().trim();
  const name = String(user.name || '').toLowerCase().trim();
  return (
    email === 'nithesh@alphaelevators.com' ||
    email === 'nithesh@alphaelevators.in' ||
    email === 'nitesh@alpha.com' ||
    name.includes('nithesh') ||
    name.includes('nithish')
  );
};

/**
 * POST /api/auth/login
 */
authRouter.post('/login', async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required' });
    }

    const input = String(email || '').toLowerCase().trim();
    const cleanUsername = input.replace(/@.*$/, '').trim();

    // Auto-repair / provision known BDM accounts (e.g. balaji@alpha.com) if password is password123
    const matchedBdmSpec = ALL_BDMS.find(
      (b) => b.email.toLowerCase() === input || b.email.toLowerCase().replace(/@.*$/, '') === cleanUsername
    );
    if (matchedBdmSpec && password === 'password123') {
      const bdmHash = await bcrypt.hash('password123', 10);
      await User.findOneAndUpdate(
        { email: matchedBdmSpec.email.toLowerCase() },
        {
          $set: {
            name: matchedBdmSpec.name,
            email: matchedBdmSpec.email.toLowerCase(),
            role: 'BDM',
            phone: matchedBdmSpec.phone,
            passwordHash: bdmHash,
            isActive: true,
          },
        },
        { upsert: true, new: true }
      );
    }

    // Auto-provision Bala (bala@alphaelevators.com) if logging in as bala with bala123
    if ((input === 'bala@alphaelevators.com' || cleanUsername === 'bala') && password === 'bala123') {
      const balaHash = await bcrypt.hash('bala123', 10);
      await User.findOneAndUpdate(
        { email: 'bala@alphaelevators.com' },
        {
          $set: {
            name: 'Bala',
            email: 'bala@alphaelevators.com',
            role: 'LOGISTICS_TL',
            phone: '+91 98401 77884',
            passwordHash: balaHash,
            isActive: true,
          },
        },
        { upsert: true, new: true }
      );
    }

    // Auto-provision Maari (maari@alphaelevators.com / siteinspector@alphaelevators.com)
    if (
      (cleanUsername === 'maari' || cleanUsername === 'siteinspector') &&
      (password === 'maari123' || password === 'site123')
    ) {
      const maariEmail = cleanUsername === 'maari' ? 'maari@alphaelevators.com' : 'siteinspector@alphaelevators.com';
      const maariHash = await bcrypt.hash(password, 10);
      await User.findOneAndUpdate(
        { email: maariEmail },
        {
          $set: {
            name: 'Maari',
            email: maariEmail,
            role: 'SITE_INSPECTOR',
            phone: '+91 98401 77885',
            passwordHash: maariHash,
            isActive: true,
          },
        },
        { upsert: true, new: true }
      );
    }

    const user = await User.findOne({
      $or: [
        { email: input },
        { email: `${cleanUsername}@alpha.com` },
        { email: `${cleanUsername}@alphaelevators.com` },
        { email: `${cleanUsername}@alphaelevators.in` },
        { name: new RegExp(`^${input}$`, 'i') },
        { name: new RegExp(`^${cleanUsername}$`, 'i') },
        { name: new RegExp(`^${input.replace(/[^a-z0-9]/g, '.*')}$`, 'i') },
      ],
    });
    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    if (!user.isActive) {
      return res.status(403).json({ success: false, message: 'Account is deactivated. Contact Admin.' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    const isBalajiBdm = /^balaji@/i.test(user.email || '');
    const resolvedRole = isBalajiBdm ? 'BDM' : user.role;
    const resolvedName =
      /sneha\s*roy/i.test(user.name || '') || (user.role === 'CRM' && user.email === 'crm@alphaelevators.com')
        ? 'Dimple Sharma'
        : isBalajiBdm
        ? 'Balaji VB'
        : resolvedRole === 'SITE_INSPECTOR'
        ? 'Maari'
        : user.name;

    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          lastLoginAt: new Date(),
          ...(resolvedName !== user.name ? { name: resolvedName } : {}),
          ...(resolvedRole !== user.role ? { role: resolvedRole } : {}),
        },
      }
    );

    // Issue a non-expiring JWT token so logged-in users stay signed in until they manually log out
    const token = jwt.sign(
      {
        id: user._id,
        email: user.email,
        role: resolvedRole,
        name: resolvedName,
      },
      config.jwtSecret
    );

    return res.status(200).json({
      success: true,
      token,
      user: {
        id: user._id,
        name: resolvedName,
        email: user.email,
        role: resolvedRole,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/auth/me
 */
authRouter.get('/me', authenticate, (req: AuthRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Not authenticated' });
  }

  const resolvedMeName =
    /sneha\s*roy/i.test(req.user.name || '') || (req.user.role === 'CRM' && req.user.email === 'crm@alphaelevators.com')
      ? 'Dimple Sharma'
      : req.user.name;

  return res.json({
    success: true,
    user: {
      id: req.user._id,
      name: resolvedMeName,
      email: req.user.email,
      role: req.user.role,
      phone: req.user.phone,
    },
  });
});

/**
 * POST /api/auth/change-password
 * Allows Nithesh Babu (nithesh@alphaelevators.com) to change his own login password
 */
authRouter.post('/change-password', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Not authenticated' });
    }

    if (!isNitheshBabuUser(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Nithesh Babu (nithesh@alphaelevators.com) is authorized to use this Change Password option.',
      });
    }

    const { currentPassword, newPassword, confirmPassword } = req.body || {};

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Current password and new password are required.',
      });
    }

    const trimmedNewPassword = String(newPassword).trim();
    if (trimmedNewPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters long.',
      });
    }

    if (confirmPassword !== undefined && String(confirmPassword) !== String(newPassword)) {
      return res.status(400).json({
        success: false,
        message: 'New password and confirm password do not match.',
      });
    }

    if (String(currentPassword) === String(newPassword)) {
      return res.status(400).json({
        success: false,
        message: 'New password must be different from your current password.',
      });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    const isMatch = await bcrypt.compare(String(currentPassword), user.passwordHash);
    if (!isMatch) {
      return res.status(400).json({
        success: false,
        message: 'Current password is incorrect.',
      });
    }

    const newHash = await bcrypt.hash(String(newPassword), 10);
    await User.updateOne(
      { _id: user._id },
      { $set: { passwordHash: newHash } }
    );

    return res.json({
      success: true,
      message: 'Password updated successfully! Please use your new password on your next login.',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message || 'Failed to change password' });
  }
});

/**
 * GET /api/auth/bdms
 * Returns a list of BDMs for assignment
 */
authRouter.get('/bdms', async (req: Request, res: Response) => {
  try {
    const bdms = await User.find({ role: 'BDM', isActive: true })
      .select('_id name email role phone')
      .sort({ name: 1 });
    return res.json({ success: true, count: bdms.length, data: bdms });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});
