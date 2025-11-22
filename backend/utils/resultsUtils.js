const Mark = require('../models/Mark');
const Participation = require('../models/Participation');
const JuryAssignment = require('../models/JuryAssignment');
const mongoose = require('mongoose');

/**
 * Gather participations for a competition + category with competitor snapshot
 * If subCategory is provided, filter by it; otherwise get all for the category
 */
async function gatherParticipations(competitionId, categoryId, subCategory) {
  const query = { competitionId, categoryId };
  
  // Only add subCategory to query if it's provided and valid
  if (subCategory) {
    query.subCategory = subCategory;
  }
  
  return Participation.find(query).populate('competitorId');
}

/**
 * Compute aggregated entries for the given participations.
 * Returns entries with per-jury mark details and averages.
 */
async function computeEntries(participations) {
  const entries = [];
  for (const p of participations) {
    const marks = await Mark.find({ participationId: p._id });
    const count = marks.length;
    const totals = marks.reduce((acc, m) => {
      acc.memorization = (acc.memorization || 0) + (m.memorizationTotal || 0);
      acc.tajweed = (acc.tajweed || 0) + (m.tajweedTotal || 0);
      acc.performance = (acc.performance || 0) + (m.performanceScore || 0);
      acc.total = (acc.total || 0) + (m.total || 0);
      return acc;
    }, {});

    const avg = count
      ? {
          memorization: totals.memorization / count,
          tajweed: totals.tajweed / count,
          performance: totals.performance / count,
          total: totals.total / count,
        }
      : { memorization: 0, tajweed: 0, performance: 0, total: 0 };

    const markDetails = marks.map(m => ({
      juryId: m.juryId,
      memorizationTotal: m.memorizationTotal,
      tajweedTotal: m.tajweedTotal,
      performanceScore: m.performanceScore,
      total: m.total,
      confirmed: m.confirmed
    }));

    entries.push({
      participationId: p._id,
      competitorSnapshot: {
        firstName: p.competitorId?.firstName,
        lastName: p.competitorId?.lastName,
        competitorId: p.competitorId?._id
      },
      marks: markDetails,
      count,
      avg
    });
  }

  // sort descending by avg.total
  entries.sort((a, b) => (b.avg?.total || 0) - (a.avg?.total || 0));
  return entries;
}

/**
 * Check whether results can be shown: all jury members submitted marks
 * or requester is president (override).
 * Returns { allowed: boolean, reason: string }
 */
async function canShowResults(competitionId, categoryId, requesterId) {
  // Validate IDs
  if (!mongoose.Types.ObjectId.isValid(competitionId) || !mongoose.Types.ObjectId.isValid(categoryId)) {
    console.log('❌ Invalid IDs');
    return { allowed: false, reason: 'Invalid competitionId or categoryId' };
  }

  // Get jury assignment
  const ja = await JuryAssignment.findOne({ competitionId, categoryId });
  if (!ja) {
    console.log('❌ No jury assignment found');
    return { allowed: false, reason: 'No jury assignment found for this category' };
  }

  const juryCount = (ja.juryMembers || []).length;
  
  // If no jury members assigned, cannot show results
  if (juryCount === 0) {
    console.log('❌ No jury members assigned');
    return { allowed: false, reason: 'No jury members assigned' };
  }

  // Get participations WITHOUT subCategory filter (check entire category)
  // This ensures we check ALL participations in the category
  const participations = await Participation.find({ competitionId, categoryId }).populate('competitorId');
  
  console.log(`📊 Found ${participations.length} participations for category ${categoryId}`);
  
  // CRITICAL: If there are no participations, cannot show results
  if (participations.length === 0) {
    console.log('❌ No participations found');
    return { allowed: false, reason: 'No participations found for this category' };
  }

  // Check if requester is president (for override capability)
  const presidentEntry = (ja.juryMembers || []).find(m => m.role === 'president');
  const presidentId = presidentEntry ? String(presidentEntry.userId) : null;
  const isPresident = requesterId && presidentId && String(requesterId) === presidentId;

  console.log(`👤 Requester ${requesterId} is president: ${isPresident}`);
  console.log(`👥 Need marks from ${juryCount} jury members for each participation`);

  // Check each participation has marks from all jury members
  let allMarksSubmitted = true;
  let missingMarksDetails = [];

  for (const p of participations) {
    const marks = await Mark.find({ participationId: p._id });
    const competitorName = `${p.competitorId?.firstName || ''} ${p.competitorId?.lastName || ''}`.trim() || 'Unknown';
    
    console.log(`  📝 Participation ${p._id.toString().slice(-6)} (${competitorName}): ${marks.length}/${juryCount} marks`);
    
    if (marks.length < juryCount) {
      allMarksSubmitted = false;
      missingMarksDetails.push(`${competitorName} (${marks.length}/${juryCount})`);
    }
  }

  // If all marks submitted, everyone can see results
  if (allMarksSubmitted) {
    console.log('✅ All marks submitted by all jury members');
    return { allowed: true, reason: 'All jury members submitted marks' };
  }

  // Not all marks submitted
  console.log(`⚠️ Missing marks for: ${missingMarksDetails.join(', ')}`);

  // Only president can override
  if (isPresident) {
    console.log('✅ President override - allowing despite missing marks');
    return { 
      allowed: true, 
      reason: 'Allowed by president override' 
    };
  }

  // Regular jury member cannot see results yet
  console.log('❌ Not all marks submitted and requester is not president');
  return { 
    allowed: false, 
    reason: `Not all marks submitted. Missing marks for: ${missingMarksDetails.slice(0, 3).join(', ')}${missingMarksDetails.length > 3 ? '...' : ''}` 
  };
}

module.exports = {
  gatherParticipations,
  computeEntries,
  canShowResults
};